import { HardcoverRequestError } from "./hardcoverClient";
import { HARDCOVER_PROVIDER } from "./hardcoverConstants";
import { ProgressReadState } from "./hardcoverProgressRead";
import type { PendingProgress } from "./hardcoverProgressRows";
import {
  IdentityChangedError,
  suppressedResult,
  type BookState,
  type HardcoverProgressDeps,
  type ProgressIdentity,
  type SendResult,
} from "./hardcoverProgressSupport";
import { pageForPercent } from "../shared/hardcoverPosition";

export type { HardcoverProgressDeps } from "./hardcoverProgressSupport";

/** Whether one drain may run, and the consent rule that allows it. */
interface DrainGate {
  held: boolean;
  /** RFC 3339 consent cutoff when future-only consent lifts the hold. */
  cutoff: string | null;
}

export const PROGRESS_QUIET_MS = 60_000;
export const PROGRESS_CAP_MS = 300_000;
export const PROGRESS_FLOOR_MS = 15_000;
export const PROGRESS_RETRY_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000];

export class HardcoverProgressSync {
  private readonly deps: HardcoverProgressDeps;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly identity: ProgressIdentity | null;
  private readonly read: ProgressReadState;
  private readonly states = new Map<string, BookState>();
  private stopped = false;

  constructor(deps: HardcoverProgressDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.identity = deps.identity ?? null;
    this.read = new ProgressReadState({
      graphql: deps.graphql,
      sidecar: deps.sidecar,
      now: this.now,
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.listAndSchedule(false);
  }

  stop(): void {
    this.stopped = true;
    for (const state of this.states.values()) {
      if (state.timer !== null) this.clearTimer(state.timer);
      state.timer = null;
    }
  }

  /**
   * The verified account identity changed (sign-in, account switch,
   * revocation, re-verification): drop every account-scoped in-memory state
   * — read state, timers, in-flight scheduling — so a stale callback can
   * never fire another account's session, then re-list the held queue.
   */
  handleIdentityChanged(): void {
    for (const state of this.states.values()) {
      this.clearVolatileState(state);
    }
    void this.listAndSchedule(true).catch(() => undefined);
  }

  private async listAndSchedule(immediate: boolean): Promise<void> {
    const pending = await this.callList();
    for (const row of pending) {
      if (row.provider !== HARDCOVER_PROVIDER) continue;
      const state = this.stateFor(row.bookUid);
      if (immediate) {
        state.firstQueuedAt ??= this.now();
        this.schedule(row.bookUid, true);
      } else {
        this.noteQueued(row.bookUid, row.progressPercent >= 100);
      }
    }
  }

  /** Forget everything account- or run-scoped about one book. */
  private clearVolatileState(state: BookState): void {
    if (state.timer !== null) {
      this.clearTimer(state.timer);
      state.timer = null;
    }
    state.readState = null;
    state.firstQueuedAt = null;
    state.lastEventAt = null;
    state.lastSentAt = null;
    state.lastSentPage = null;
    state.lastSentFinished = false;
    state.attempt = 0;
    state.immediate = false;
    state.immediateUntil = null;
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
    // Held for its verified owner: no sends, no retry ladder, the queued
    // row stays until the owner is verified again (exoshelf-8sfi.1). An
    // active future-only consent lets the drain run for the verified
    // account; the cutoff is applied to the row below (exoshelf-8sfi.2).
    const gate = await this.writeGate();
    if (gate.held) return;
    const epoch = this.identity?.epoch() ?? 0;
    const stale = (): boolean => this.identity !== null && this.identity.epoch() !== epoch;
    const guard = (): void => {
      if (stale()) throw new IdentityChangedError();
    };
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
    if (gate.cutoff !== null) {
      // Both stamps are RFC 3339 UTC with milliseconds from the sidecar
      // clock, so the string compare decides what predates the consent.
      if (pending.queuedAt < gate.cutoff) return;
    }

    state.sending = true;
    let result: SendResult | null = null;
    let dropped = false;
    let retry: { delay: number; consumed: boolean } | null = null;
    try {
      result = await this.sendOne(bookUid, pending, state, guard);
    } catch (error) {
      if (error instanceof IdentityChangedError) {
        dropped = true;
      } else {
        console.error("[hardcover] progress send failed:", error);
        retry = this.retryPlan(error, state);
      }
    } finally {
      state.sending = false;
    }

    if (dropped || stale()) {
      // The verified identity changed mid-flight: nothing may be
      // acknowledged or cached, and the queued row keeps its owner's claim.
      this.clearVolatileState(state);
      this.schedule(bookUid, true);
      return;
    }
    if (retry !== null) {
      if (retry.consumed) state.attempt += 1;
      this.scheduleAt(bookUid, retry.delay);
      return;
    }
    if (result === null) return;
    if (result.suppressed) {
      state.lastSentPage = null;
      state.lastSentFinished = false;
      state.readState = null;
      state.attempt = 0;
      this.resetQueue(state);
      return;
    }
    if (result.deferred) {
      state.attempt += 1;
      const index = Math.min(state.attempt, PROGRESS_RETRY_MS.length - 1);
      this.scheduleAt(bookUid, PROGRESS_RETRY_MS[index] ?? 60_000);
      return;
    }

    if (result.sent || result.unchanged) {
      try {
        guard();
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

  /**
   * Whether one drain may run and under what rule: `held` keeps writes off,
   * `cutoff` is the RFC 3339 consent cutoff when future-only consent lifts
   * the hold for the verified account, and both clear for the owner.
   */
  private async writeGate(): Promise<DrainGate> {
    if (this.identity === null) return { held: false, cutoff: null };
    if (await this.identity.isOwner()) return { held: false, cutoff: null };
    const cutoff = await this.identity.consent();
    return { held: cutoff === null, cutoff };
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
    guard: () => void,
  ): Promise<SendResult> {
    const stored = await this.read.storedState(bookUid);
    if (stored.match === null) {
      return {
        sent: false,
        unchanged: false,
        deferred: true,
        suppressed: false,
        page: null,
        finished: false,
      };
    }
    if (stored.userBook?.removedOnSite === true) {
      state.readState = null;
      return suppressedResult();
    }
    const rememberedUserBookId = stored.userBook?.userBookId ?? null;
    const percent = pending.progressPercent;
    const finished = percent >= 100;
    const readStateWasCached = state.readState !== null;
    guard();
    const readState = await this.read.ensureReadState(stored.match.facts, state);
    if (
      await this.read.holdIfRemovedOnSite(
        bookUid,
        stored.match.facts.hardcoverBookId,
        state,
        readState,
        rememberedUserBookId,
        guard,
      )
    ) {
      return suppressedResult();
    }
    const page = pageForPercent(percent, readState.pages, finished);
    if (page !== null && page === state.lastSentPage && finished === state.lastSentFinished) {
      return { sent: false, unchanged: true, deferred: false, suppressed: false, page, finished };
    }

    const pushed = await this.read.push(
      bookUid,
      stored.match.facts,
      percent,
      finished,
      readState,
      state,
      readStateWasCached,
      rememberedUserBookId,
      guard,
    );
    if (pushed.suppressed) return suppressedResult();
    return {
      sent: true,
      unchanged: false,
      deferred: false,
      suppressed: false,
      page: pushed.page,
      finished,
    };
  }
}
