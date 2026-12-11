import { HardcoverRequestError } from "./hardcoverClient";
import { firstMe, numberOrNull } from "./hardcoverFacts";
import {
  AUDIOBOOK_READING_FORMAT_ID,
  DROPPED_STATUS_ID,
  HARDCOVER_PROVIDER,
  INSERT_PROGRESS_USER_BOOK_MUTATION,
  PAUSED_STATUS_ID,
  READER_PROGRESS_QUERY,
  READING_LABEL,
  READING_STATUS_ID,
  READ_LABEL,
  READ_STATUS_ID,
  UPDATE_USER_BOOK_STATUS_MUTATION,
  UPSERT_USER_BOOK_READ_MUTATION,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import { findEdition, pageForPercent } from "../shared/hardcoverPosition";
import type {
  HardcoverEditionFacts,
  HardcoverFacts,
  HardcoverUserBook,
} from "../shared/hardcoverMatch";

export const PROGRESS_QUIET_MS = 60_000;
export const PROGRESS_CAP_MS = 300_000;
export const PROGRESS_FLOOR_MS = 15_000;
export const PROGRESS_RETRY_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000];

interface PendingProgress {
  bookUid: string;
  provider: string;
  progressPercent: number;
  queuedAt: string;
}

interface StoredMatchState {
  match: { editionId: number | null; facts: HardcoverFacts } | null;
  userBook: HardcoverUserBook | null;
}

interface EditionRow {
  id?: number | null;
  pages?: number | null;
  edition_format?: string | null;
  reading_format_id?: number | null;
  audio_seconds?: number | null;
}

interface ReadRow {
  id?: number | null;
  progress?: number | null;
  progress_pages?: number | null;
  edition_id?: number | null;
  edition?: EditionRow | null;
}

interface UserBookRow {
  id?: number | null;
  edition_id?: number | null;
  rating?: number | null;
  user_book_status?: { status?: string | null; slug?: string | null } | null;
  user_book_reads?: ReadRow[] | null;
}

interface Me {
  user_books?: UserBookRow[] | null;
}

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

interface ReadState {
  userBookId: number | null;
  statusLabel: string | null;
  editionId: number | null;
  pages: number | null;
}

interface SendResult {
  sent: boolean;
  unchanged: boolean;
  deferred: boolean;
  page: number | null;
  finished: boolean;
}

function statusLabelOf(row: UserBookRow | null): string | null {
  if (row === null) return null;
  return row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
}

function statusIdOf(label: string | null): number | null {
  const normalized = (label ?? "").toLowerCase();
  if (normalized === "read" || normalized === "finished") return READ_STATUS_ID;
  if (normalized === "currently reading" || normalized === "reading") return READING_STATUS_ID;
  if (normalized === "want to read") return WANT_TO_READ_STATUS_ID;
  if (normalized === "paused") return PAUSED_STATUS_ID;
  if (normalized === "dnf" || normalized === "dropped") return DROPPED_STATUS_ID;
  return null;
}

function isAudiobook(edition: EditionRow | HardcoverEditionFacts | null | undefined): boolean {
  if (edition === null || edition === undefined) return false;
  const format =
    "edition_format" in edition
      ? (edition.edition_format ?? "")
      : ((edition as HardcoverEditionFacts).format ?? "");
  if (format.toLowerCase() === "audiobook") return true;
  const readingFormat = "reading_format_id" in edition ? edition.reading_format_id : null;
  if (readingFormat === AUDIOBOOK_READING_FORMAT_ID) return true;
  const audio = "audio_seconds" in edition ? edition.audio_seconds : null;
  return typeof audio === "number" && audio > 0;
}

function isoDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function mutationError(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") return "no response from Hardcover";
  const error = (payload as { error?: unknown }).error;
  return typeof error === "string" && error.trim() !== "" ? error : null;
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
      } catch {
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
    const readState = await this.ensureReadState(stored.match.facts, state);
    const page = pageForPercent(percent, readState.pages, finished);
    if (page !== null && page === state.lastSentPage && finished === state.lastSentFinished) {
      return { sent: false, unchanged: true, deferred: false, page, finished };
    }

    const pushed = await this.push(bookUid, stored.match.facts, percent, finished, readState);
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
      userBookId: numberOrNull(row?.id),
      statusLabel: statusLabelOf(row),
      editionId,
      pages,
    };
    state.readState = readState;
    return readState;
  }

  private async push(
    bookUid: string,
    facts: HardcoverFacts,
    percent: number,
    finished: boolean,
    readState: ReadState,
  ): Promise<{ page: number | null }> {
    const bookId = facts.hardcoverBookId;
    let userBookId = readState.userBookId;
    let statusLabel = readState.statusLabel;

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
    } else {
      const target = finished ? READ_STATUS_ID : READING_STATUS_ID;
      if (statusIdOf(statusLabel) !== target) {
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
      }
    }

    const page = pageForPercent(percent, readState.pages, finished);
    if (page !== null) {
      const datesRead: Record<string, unknown> = { progress_pages: page };
      if (readState.editionId !== null) datesRead.edition_id = readState.editionId;
      if (finished) datesRead.finished_at = isoDate(this.now());
      const data = await this.deps.graphql<Record<string, unknown>>(
        UPSERT_USER_BOOK_READ_MUTATION,
        { userBookId, datesRead: [datesRead] },
      );
      const error = mutationError(data.upsert_user_book_reads);
      if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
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
