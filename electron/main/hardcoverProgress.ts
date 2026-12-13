import { HardcoverRequestError } from "./hardcoverClient";
import { firstMe, numberOrNull } from "./hardcoverFacts";
import {
  HARDCOVER_PROVIDER,
  INSERT_PROGRESS_USER_BOOK_MUTATION,
  INSERT_USER_BOOK_READ_MUTATION,
  READER_PROGRESS_QUERY,
  READING_LABEL,
  READING_STATUS_ID,
  READ_LABEL,
  READ_STATUS_ID,
  UPDATE_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_STATUS_MUTATION,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import {
  isAudiobook,
  isoDate,
  mutationError,
  statusIdOf,
  statusLabelOf,
  type Me,
  type PendingProgress,
  type ReadState,
  type StoredMatchState,
  type UserBookRow,
} from "./hardcoverProgressRows";
import { findEdition, pageForPercent } from "../shared/hardcoverPosition";
import type { HardcoverFacts } from "../shared/hardcoverMatch";

export const PROGRESS_QUIET_MS = 60_000;
export const PROGRESS_CAP_MS = 300_000;
export const PROGRESS_FLOOR_MS = 15_000;
export const PROGRESS_RETRY_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000];

export interface HardcoverProgressDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface BookState {
  firstQueuedAt: number | null;
  lastEventAt: number | null;
  lastSentAt: number | null;
  lastSentPage: number | null;
  lastSentFinished: boolean;
  attempt: number;
  timer: unknown;
  sending: boolean;
  immediate: boolean;
  immediateUntil: number | null;
  readState: ReadState | null;
}

interface SendResult {
  sent: boolean;
  unchanged: boolean;
  deferred: boolean;
  page: number | null;
  finished: boolean;
}

export class HardcoverProgressSync {
  private readonly deps: HardcoverProgressDeps;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly states = new Map<string, BookState>();
  private stopped = false;

  constructor(deps: HardcoverProgressDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Drain turns left queued by a previous run. */
  async start(): Promise<void> {
    this.stopped = false;
    const pending = await this.callList();
    for (const row of pending) {
      if (row.provider !== HARDCOVER_PROVIDER) continue;
      this.noteQueued(row.bookUid, row.progressPercent >= 100);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const state of this.states.values()) {
      if (state.timer !== null) this.clearTimer(state.timer);
      state.timer = null;
    }
  }

  handleEvent(name: string, payload: unknown): void {
    if (name === "provider-progress-queued") {
      const event = payload as { bookUid?: unknown; provider?: unknown; finished?: unknown };
      if (event.provider !== HARDCOVER_PROVIDER || typeof event.bookUid !== "string") return;
      this.noteQueued(event.bookUid, event.finished === true);
      return;
    }
    if (name === "reader-closed") {
      const bookUid = (payload as { bookUid?: unknown } | null)?.bookUid;
      if (typeof bookUid !== "string") return;
      const state = this.stateFor(bookUid);
      state.immediateUntil = this.now() + 10_000;
      if (!state.sending) this.schedule(bookUid, true);
      return;
    }
    if (name === "hardcover-changed") {
      const bookUid = (payload as { bookUid?: unknown } | null)?.bookUid;
      if (typeof bookUid !== "string") return;
      const state = this.stateFor(bookUid);
      if (!state.sending) this.schedule(bookUid, state.immediate);
    }
  }

  private stateFor(bookUid: string): BookState {
    let state = this.states.get(bookUid);
    if (state === undefined) {
      state = {
        firstQueuedAt: null,
        lastEventAt: null,
        lastSentAt: null,
        lastSentPage: null,
        lastSentFinished: false,
        attempt: 0,
        timer: null,
        sending: false,
        immediate: false,
        immediateUntil: null,
        readState: null,
      };
      this.states.set(bookUid, state);
    }
    return state;
  }

  private noteQueued(bookUid: string, finished: boolean): void {
    const state = this.stateFor(bookUid);
    const now = this.now();
    state.firstQueuedAt ??= now;
    state.lastEventAt = now;
    if (finished) state.immediate = true;
    this.schedule(bookUid, finished);
  }

  private schedule(bookUid: string, immediate: boolean): void {
    if (this.stopped) return;
    const state = this.stateFor(bookUid);
    if (state.sending) return;
    if (state.timer !== null) {
      this.clearTimer(state.timer);
      state.timer = null;
    }
    const now = this.now();
    const closeImmediate = state.immediateUntil !== null && now <= state.immediateUntil;
    const floor =
      state.lastSentAt === null ? 0 : Math.max(0, state.lastSentAt + PROGRESS_FLOOR_MS - now);
    let delay: number;
    if (immediate || state.immediate || closeImmediate) {
      delay = floor;
    } else {
      const quiet = Math.max(0, PROGRESS_QUIET_MS - (now - (state.lastEventAt ?? now)));
      const cap =
        state.firstQueuedAt === null
          ? Number.POSITIVE_INFINITY
          : Math.max(0, state.firstQueuedAt + PROGRESS_CAP_MS - now);
      delay = Math.max(floor, Math.min(quiet, cap));
    }
    this.scheduleAt(bookUid, delay);
  }

  private scheduleAt(bookUid: string, delay: number): void {
    const state = this.stateFor(bookUid);
    if (state.timer !== null) this.clearTimer(state.timer);
    state.timer = this.setTimer(() => {
      state.timer = null;
      void this.drain(bookUid);
    }, delay);
  }

  private async drain(bookUid: string): Promise<void> {
    const state = this.stateFor(bookUid);
    if (state.sending || this.stopped) return;
    let pending: PendingProgress | null;
    try {
      pending = await this.pendingFor(bookUid);
    } catch {
      this.scheduleAt(bookUid, PROGRESS_RETRY_MS[0] ?? 60_000);
      return;
    }
    if (pending === null) {
      this.resetQueue(state);
      return;
    }

    state.sending = true;
    let result: SendResult | null = null;
    let retry: { delay: number; consumed: boolean } | null = null;
    try {
      result = await this.sendOne(bookUid, pending, state);
    } catch (error) {
      console.error("[hardcover] progress send failed:", error);
      retry = this.retryPlan(error, state);
    } finally {
      state.sending = false;
    }

    if (retry !== null) {
      if (retry.consumed) state.attempt += 1;
      this.scheduleAt(bookUid, retry.delay);
      return;
    }
    if (result === null) return;
    if (result.deferred) {
      state.attempt += 1;
      const index = Math.min(state.attempt, PROGRESS_RETRY_MS.length - 1);
      this.scheduleAt(bookUid, PROGRESS_RETRY_MS[index] ?? 60_000);
      return;
    }

    if (result.sent || result.unchanged) {
      try {
        await this.deps.sidecar.call("ack_provider_progress", {
          bookUid,
          provider: HARDCOVER_PROVIDER,
          queuedAt: pending.queuedAt,
        });
      } catch (error) {
        console.error("[hardcover] progress ack failed:", error);
        this.scheduleAt(bookUid, PROGRESS_RETRY_MS[0] ?? 60_000);
        return;
      }
    }
    if (result.sent) {
      state.attempt = 0;
      state.lastSentAt = this.now();
      state.lastSentPage = result.page;
      state.lastSentFinished = result.finished;
      state.immediate = false;
    }

    const next = await this.pendingFor(bookUid).catch(() => null);
    if (next === null) {
      this.resetQueue(state);
    } else {
      this.schedule(bookUid, state.immediate);
    }
  }

  private retryPlan(error: unknown, state: BookState): { delay: number; consumed: boolean } {
    if (error instanceof HardcoverRequestError && error.status === 429) {
      if (error.retryAfterMs !== null) {
        return { delay: Math.max(error.retryAfterMs, 0), consumed: false };
      }
    }
    const index = Math.min(state.attempt, PROGRESS_RETRY_MS.length - 1);
    return { delay: PROGRESS_RETRY_MS[index] ?? 86_400_000, consumed: true };
  }

  private resetQueue(state: BookState): void {
    state.firstQueuedAt = null;
    state.lastEventAt = null;
    state.attempt = 0;
  }

  private async callList(): Promise<PendingProgress[]> {
    const rows = (await this.deps.sidecar.call("list_pending_provider_progress")) as
      | PendingProgress[]
      | null;
    return Array.isArray(rows) ? rows : [];
  }

  private async pendingFor(bookUid: string): Promise<PendingProgress | null> {
    const row = (await this.deps.sidecar.call("get_pending_provider_progress", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as PendingProgress | null;
    return row !== null && typeof row?.queuedAt === "string" ? row : null;
  }

  private async sendOne(
    bookUid: string,
    pending: PendingProgress,
    state: BookState,
  ): Promise<SendResult> {
    const stored = await this.storedState(bookUid);
    if (stored.match === null) {
      return { sent: false, unchanged: false, deferred: true, page: null, finished: false };
    }
    const percent = pending.progressPercent;
    const finished = percent >= 100;
    const readStateWasCached = state.readState !== null;
    const readState = await this.ensureReadState(stored.match.facts, state);
    const page = pageForPercent(percent, readState.pages, finished);
    if (page !== null && page === state.lastSentPage && finished === state.lastSentFinished) {
      return { sent: false, unchanged: true, deferred: false, page, finished };
    }

    const pushed = await this.push(
      bookUid,
      stored.match.facts,
      percent,
      finished,
      readState,
      state,
      readStateWasCached,
    );
    return { sent: true, unchanged: false, deferred: false, page: pushed.page, finished };
  }

  private async ensureReadState(facts: HardcoverFacts, state: BookState): Promise<ReadState> {
    if (state.readState !== null) return state.readState;
    const row = await this.readProgress(facts.hardcoverBookId);
    const read = row?.user_book_reads?.[0] ?? null;
    const editionId =
      numberOrNull(read?.edition_id) ?? numberOrNull(row?.edition_id) ?? facts.edition?.id ?? null;
    const readEdition = read?.edition ?? null;
    const pages = isAudiobook(readEdition)
      ? null
      : (numberOrNull(readEdition?.pages) ??
        findEdition(facts, editionId)?.pages ??
        facts.edition?.pages ??
        null);
    const readState: ReadState = {
      readId: numberOrNull(read?.id),
      userBookId: numberOrNull(row?.id),
      statusLabel: statusLabelOf(row),
      editionId,
      pages,
      startedAt: typeof read?.started_at === "string" ? read.started_at : null,
    };
    state.readState = readState;
    return readState;
  }

  private async reloadReadState(facts: HardcoverFacts, state: BookState): Promise<ReadState> {
    state.readState = null;
    return this.ensureReadState(facts, state);
  }

  private async push(
    bookUid: string,
    facts: HardcoverFacts,
    percent: number,
    finished: boolean,
    readState: ReadState,
    state: BookState,
    readStateWasCached: boolean,
  ): Promise<{ page: number | null }> {
    const bookId = facts.hardcoverBookId;
    let userBookId = readState.userBookId;
    let statusLabel = readState.statusLabel;
    let statusChanged = false;

    // The cached status may be stale. Before any automatic status write,
    // re-fetch the current remote status so the reader's newest choice on the
    // site wins; when the fetch fails, the cached status drives the whitelist
    // and the position push is never blocked (ADR 0026 D3).
    const writePlanned = userBookId === null || statusWriteAllowed(finished, statusLabel);
    if (writePlanned && readStateWasCached) {
      try {
        readState = await this.reloadReadState(facts, state);
        userBookId = readState.userBookId;
        statusLabel = readState.statusLabel;
      } catch {
        // Fall back to the cached status and carry on.
      }
    }

    if (userBookId === null) {
      const editionId = readState.editionId ?? facts.edition?.id ?? null;
      const object: Record<string, unknown> = {
        book_id: bookId,
        status_id: finished ? READ_STATUS_ID : READING_STATUS_ID,
      };
      if (editionId !== null) object.edition_id = editionId;
      const data = await this.deps.graphql<Record<string, unknown>>(
        INSERT_PROGRESS_USER_BOOK_MUTATION,
        { object },
      );
      const payload = data.insert_user_book;
      const error = mutationError(payload);
      if (error !== null) throw new Error(`Hardcover could not add this book: ${error}`);
      userBookId = numberOrNull((payload as { id?: unknown } | null)?.id);
      if (userBookId === null) throw new Error("Hardcover did not return the library entry id.");
      readState.userBookId = userBookId;
      statusLabel = finished ? READ_LABEL : READING_LABEL;
      readState.statusLabel = statusLabel;
      statusChanged = true;
    } else {
      // Paused, Did Not Finish, and Read books get position only (ADR 0026).
      const target = finished ? READ_STATUS_ID : READING_STATUS_ID;
      const allowed = statusWriteAllowed(finished, statusLabel);
      if (allowed && statusIdOf(statusLabel) !== target) {
        const object: Record<string, unknown> = { status_id: target };
        if (readState.editionId !== null) object.edition_id = readState.editionId;
        const data = await this.deps.graphql<Record<string, unknown>>(
          UPDATE_USER_BOOK_STATUS_MUTATION,
          { id: userBookId, object },
        );
        const error = mutationError(data.update_user_book);
        if (error !== null) throw new Error(`Hardcover could not update the status: ${error}`);
        statusLabel = finished ? READ_LABEL : READING_LABEL;
        readState.statusLabel = statusLabel;
        statusChanged = true;
      }
    }

    if (statusChanged) {
      readState = await this.reloadReadState(facts, state);
    }

    const page = pageForPercent(percent, readState.pages, finished);
    if (page !== null) {
      const object: Record<string, unknown> = { progress_pages: page };
      if (readState.editionId !== null) object.edition_id = readState.editionId;
      if (finished) object.finished_at = isoDate(this.now());
      if (readState.readId === null) {
        const userBookRead = {
          ...object,
          started_at: readState.startedAt ?? isoDate(this.now()),
        };
        const data = await this.deps.graphql<Record<string, unknown>>(
          INSERT_USER_BOOK_READ_MUTATION,
          { userBookId, userBookRead },
        );
        const payload = data.insert_user_book_read;
        const error = mutationError(payload);
        if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
        const saved = (
          payload as { user_book_read?: { id?: unknown; progress_pages?: unknown } } | null
        )?.user_book_read;
        if (numberOrNull(saved?.progress_pages) !== page) {
          throw new Error("Hardcover did not save the position.");
        }
        readState.readId = numberOrNull(saved?.id);
        readState.startedAt ??= userBookRead.started_at;
      } else {
        const data = await this.deps.graphql<Record<string, unknown>>(
          UPDATE_USER_BOOK_READ_MUTATION,
          { id: readState.readId, object },
        );
        const payload = data.update_user_book_read;
        const error = mutationError(payload);
        if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
        const saved = (payload as { user_book_read?: { progress_pages?: unknown } } | null)
          ?.user_book_read;
        if (numberOrNull(saved?.progress_pages) !== page) {
          throw new Error("Hardcover did not save the position.");
        }
      }
    }

    await this.deps.sidecar.call("set_provider_match_user_book", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      status: statusLabel,
      userBookId,
      ...(page !== null ? { progressPages: page } : {}),
      ...(readState.editionId !== null ? { editionId: readState.editionId } : {}),
    });
    return { page };
  }

  private async readProgress(bookId: number): Promise<UserBookRow | null> {
    const data = await this.deps.graphql<{ me?: Me | Me[] | null }>(READER_PROGRESS_QUERY, {
      bookId,
    });
    const me = firstMe(data);
    return me?.user_books?.[0] ?? null;
  }

  private async storedState(bookUid: string): Promise<StoredMatchState> {
    const state = (await this.deps.sidecar.call("get_provider_match_state", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as Partial<StoredMatchState> | null;
    return { match: state?.match ?? null, userBook: state?.userBook ?? null };
  }
}

/**
 * The automatic status write whitelist (ADR 0026): an explicit local finish
 * sets Read whatever the old status was, and otherwise only an unset or
 * Want-to-Read book upgrades to Currently Reading on the first progress.
 */
function statusWriteAllowed(finished: boolean, statusLabel: string | null): boolean {
  return finished
    ? statusIdOf(statusLabel) !== READ_STATUS_ID
    : statusIdOf(statusLabel) === WANT_TO_READ_STATUS_ID;
}
