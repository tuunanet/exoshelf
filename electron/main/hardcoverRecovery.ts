import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildPreview,
} from "../shared/hardcoverRebuild";
import type {
  HardcoverRecoveryAttentionItem,
  HardcoverRecoveryRunItem,
  HardcoverRecoveryRunPhase,
  HardcoverRecoveryRunState,
  HardcoverRecoveryRunTotals,
} from "../shared/hardcoverRecoveryRun";
import type { HardcoverRecoveryConsent, HardcoverStatus } from "../shared/hardcoverStatus";
import { PROGRESS_RETRY_MS } from "./hardcoverProgress";
import { CHANGE_ORDER, hasChange, runItemOf, stopReason } from "./hardcoverRebuildApplySteps";

/** One apply pass's runner-side inputs. */
export interface HardcoverRecoveryApplyOptions {
  dirtyReads: Map<number, number[]>;
  onlyBooks?: ReadonlySet<number>;
  /** The books the reader approved back by name; never a bulk resurrection. */
  approvedBooks?: ReadonlySet<number>;
  guard(): Promise<void>;
  onItemChange?(item: HardcoverRecoveryRunItem): void;
}

interface LaunchRequest {
  onlyBooks?: ReadonlySet<number>;
  approvedBooks?: ReadonlySet<number>;
}

export interface HardcoverRecoveryPreviewOptions {
  onlyBooks?: ReadonlySet<number>;
  confirmedSourceAccountId?: number;
}

export interface HardcoverRecoveryDeps {
  readStatus(): Promise<HardcoverStatus>;
  recordConsent(): Promise<HardcoverStatus>;
  clearConsent(): Promise<HardcoverStatus>;
  loadDirtyReads(accountId: number): Promise<Record<number, number[]>>;
  saveDirtyReads(accountId: number, reads: Record<number, number[]>): Promise<void>;
  preview(options?: HardcoverRecoveryPreviewOptions): Promise<HardcoverRebuildPreview>;
  apply(
    previewId: string,
    options: HardcoverRecoveryApplyOptions,
  ): Promise<HardcoverRebuildApplyResult>;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
  /** Every run-state change, forwarded to the renderer's run view. */
  emit(update: HardcoverRecoveryRunState): void;
  /** Test seam for the in-session retry waits; defaults to the ladder. */
  retryLadder?: number[];
}

/**
 * The recovery consent is live when it names the pair this device is in right
 * now: the bound held-work account and the verified signed-in account. Only
 * then may a hands-off run touch the network.
 */
export function liveRecoveryTarget(status: HardcoverStatus): number | null {
  const consent = status.recoveryConsent;
  if (!status.enabled || !status.signedIn || consent === null) return null;
  return consent.deviceAccountId === status.accountId &&
    consent.targetAccountId === status.verifiedAccountId
    ? consent.targetAccountId
    : null;
}

function stopMessageFor(status: HardcoverStatus): string {
  if (!status.enabled) return "Hardcover is turned off.";
  if (!status.signedIn) return "Hardcover is signed out.";
  return "Recovery consent is no longer active for this account pair.";
}

const TERMINAL: readonly HardcoverRecoveryRunPhase[] = ["done", "stopped"];

/** The write-then-clear debt map, persisted on every change as it happens. */
class TrackedDirtyReads extends Map<number, number[]> {
  constructor(private readonly changed: () => void) {
    super();
  }

  set(bookId: number, readIds: number[]): this {
    super.set(bookId, readIds);
    this.changed();
    return this;
  }

  delete(bookId: number): boolean {
    const removed = super.delete(bookId);
    if (removed) this.changed();
    return removed;
  }

  replace(reads: Record<number, number[]>): void {
    super.clear();
    for (const [bookId, readIds] of Object.entries(reads)) {
      super.set(Number(bookId), readIds);
    }
  }
}

/**
 * The hands-off recovery run (exoshelf-8sfi.6.1/.6.3): one consent per
 * recovery event, then entries, statuses and date-free positions apply
 * without any per-book confirmation. Failed changes retry in-session on a
 * backoff ladder; a restart resumes only the outstanding gaps while the
 * consent record is live. Every pass re-derives its plan from local evidence
 * and the apply layer's readback dedupe, so a lost response never duplicates
 * an entry or a read. Sign-out, an account change, the switch going off or a
 * revoke stop the run at its next guard and cancel the retries; the run state
 * then reads as stopped, never as finished. The run state itself (phase,
 * every change's row, the books waiting for a per-item decision) lives here so
 * a closed dialog can reattach to it.
 */
export class HardcoverRecoveryEngine {
  private running: Promise<void> | null = null;
  private pending: LaunchRequest | null = null;
  private retryTimer: unknown = null;
  private attempt = 0;
  private dirtyAccountId: number | null = null;
  private readonly dirtyReads: TrackedDirtyReads;
  private started = false;
  private runId = 0;
  private seq = 0;
  private phase: HardcoverRecoveryRunPhase = "comparing";
  private stopped: string | null = null;
  private retryAfterMs: number | null = null;
  private confirmedSourceAccountId: number | null = null;
  private readonly items = new Map<string, HardcoverRecoveryRunItem>();
  private attention: HardcoverRecoveryAttentionItem[] = [];

  constructor(private readonly deps: HardcoverRecoveryDeps) {
    this.dirtyReads = new TrackedDirtyReads(() => {
      void this.persistDirty();
    });
  }

  async readConsent(): Promise<HardcoverRecoveryConsent | null> {
    return (await this.deps.readStatus()).recoveryConsent;
  }

  /** Record consent for the live pair and start the hands-off run. */
  async grant(): Promise<HardcoverStatus> {
    const status = await this.deps.recordConsent();
    this.kick();
    return status;
  }

  /** Revoke: the record goes, any run stops at its next guard, nothing resumes. */
  async revoke(): Promise<HardcoverStatus> {
    this.markStopped("Recovery consent was revoked.");
    return this.deps.clearConsent();
  }

  /** Resume outstanding gaps; a no-op while the consent record is not live. */
  start(): void {
    this.kick();
  }

  handleEvent(name: string): void {
    if (name === "hardcover-settings-changed") this.kick();
  }

  /** The run so far, for a renderer reattaching after the dialog was closed. */
  runStatus(): HardcoverRecoveryRunState | null {
    if (!this.started) return null;
    return this.snapshot([...this.items.values()]);
  }

  /** The reader's explicit approval to add one named book back. */
  async approve(hardcoverBookId: number): Promise<HardcoverRecoveryRunState | null> {
    this.request({
      onlyBooks: new Set([hardcoverBookId]),
      approvedBooks: new Set([hardcoverBookId]),
    });
    return this.runStatus();
  }

  /** Re-check and re-apply one named book, or every outstanding gap. */
  async retry(hardcoverBookId?: number): Promise<HardcoverRecoveryRunState | null> {
    this.request(hardcoverBookId === undefined ? {} : { onlyBooks: new Set([hardcoverBookId]) });
    return this.runStatus();
  }

  /** Confirm one source account for cached statuses and re-run the comparison. */
  async confirmSource(sourceAccountId: number): Promise<HardcoverRecoveryRunState | null> {
    this.confirmedSourceAccountId = sourceAccountId;
    this.request({});
    return this.runStatus();
  }

  private kick(): void {
    this.request({});
  }

  private request(pass: LaunchRequest): void {
    if (this.running !== null) {
      // A change during a pass settles as a re-run; the dedupe keeps
      // finished writes single however often this stacks up.
      this.pending = pass;
      return;
    }
    this.cancelRetry();
    this.attempt = 0;
    this.launch(pass);
  }

  private launch(pass: LaunchRequest): void {
    this.running = this.runPass(pass)
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
        if (this.pending !== null) {
          const next = this.pending;
          this.pending = null;
          this.request(next);
        }
      });
  }

  private async runPass(pass: LaunchRequest): Promise<void> {
    const status = await this.deps.readStatus();
    const target = liveRecoveryTarget(status);
    if (target === null) {
      if (this.started && !TERMINAL.includes(this.phase)) this.markStopped(stopMessageFor(status));
      return;
    }
    this.started = true;
    this.runId += 1;
    this.stopped = null;
    this.setPhase("comparing");
    if (this.dirtyAccountId !== target) this.confirmedSourceAccountId = null;
    this.dirtyAccountId = target;
    this.dirtyReads.replace(await this.deps.loadDirtyReads(target));
    let preview: HardcoverRebuildPreview;
    try {
      preview = await this.deps.preview({
        ...(pass.onlyBooks === undefined ? {} : { onlyBooks: pass.onlyBooks }),
        ...(this.confirmedSourceAccountId === null
          ? {}
          : { confirmedSourceAccountId: this.confirmedSourceAccountId }),
      });
    } catch (error) {
      this.markStopped(stopReason(error));
      return;
    }
    const planned = this.plan(preview, pass.onlyBooks);
    this.setPhase("applying", planned);
    let result: HardcoverRebuildApplyResult;
    try {
      result = await this.deps.apply(preview.previewId, {
        dirtyReads: this.dirtyReads,
        guard: this.guard,
        onItemChange: (item) => this.noteItem(item),
        ...(pass.onlyBooks === undefined ? {} : { onlyBooks: pass.onlyBooks }),
        ...(pass.approvedBooks === undefined ? {} : { approvedBooks: pass.approvedBooks }),
      });
    } catch (error) {
      this.markStopped(stopReason(error));
      return;
    }
    await this.persistDirty();
    this.settle(result);
  }

  private readonly guard = async (): Promise<void> => {
    const status = await this.deps.readStatus();
    if (liveRecoveryTarget(status) === null) {
      throw new Error("Recovery consent was revoked.");
    }
  };

  /** The planned changes this pass may touch, before any of them runs. */
  private plan(
    preview: HardcoverRebuildPreview,
    onlyBooks: ReadonlySet<number> | undefined,
  ): HardcoverRecoveryRunItem[] {
    const changed: HardcoverRecoveryRunItem[] = [];
    for (const item of preview.items) {
      const bookId = item.hardcoverBookId;
      if (onlyBooks !== undefined && (bookId === null || !onlyBooks.has(bookId))) continue;
      for (const change of CHANGE_ORDER) {
        if (!hasChange(item, change)) continue;
        const row = runItemOf(item, change, "pending", null);
        if (this.items.has(row.key)) continue;
        this.items.set(row.key, row);
        changed.push(row);
      }
    }
    const nextAttention = preview.exceptions.map((issue) => {
      const item = preview.items.find((row) => row.hardcoverBookId === issue.hardcoverBookId);
      const addable =
        issue.hardcoverBookId !== null &&
        item !== undefined &&
        item.action === "exclude" &&
        item.proposedStatus !== null &&
        issue.kind !== "lookup-failed" &&
        item.destination !== "lookup-failed";
      const confirmable =
        issue.kind === "source-confirmation-required" &&
        issue.sourceAccountId !== null &&
        issue.sourceAccountId > 0;
      return {
        hardcoverBookId: issue.hardcoverBookId,
        titles: issue.titles,
        kind: issue.kind,
        message: issue.message,
        sourceAccountId: issue.sourceAccountId,
        addable,
        checkable:
          issue.hardcoverBookId !== null && issue.kind !== "deliberate-removal" && !confirmable,
      };
    });
    if (onlyBooks === undefined) {
      this.attention = nextAttention;
    } else {
      const kept = this.attention.filter(
        (issue) => issue.hardcoverBookId === null || !onlyBooks.has(issue.hardcoverBookId),
      );
      this.attention = [...kept, ...nextAttention];
    }
    return changed;
  }

  private noteItem(item: HardcoverRecoveryRunItem): void {
    this.items.set(item.key, item);
    this.push([item]);
  }

  private settle(result: HardcoverRebuildApplyResult): void {
    if (result.retryAfterMs !== null) {
      this.retryAfterMs = Math.max(this.retryAfterMs ?? 0, result.retryAfterMs);
    }
    if (result.stopped !== null) {
      this.markStopped(result.stopped);
      return;
    }
    if (this.phase === "stopped") {
      this.push([]);
      return;
    }
    const added = new Set<number>();
    for (const outcome of result.outcomes) {
      if (
        outcome.change === "entry" &&
        outcome.outcome === "completed" &&
        outcome.hardcoverBookId !== null
      ) {
        added.add(outcome.hardcoverBookId);
      }
    }
    if (added.size > 0) {
      this.attention = this.attention.filter(
        (issue) => issue.hardcoverBookId === null || !added.has(issue.hardcoverBookId),
      );
    }
    if (result.failed > 0) {
      this.scheduleRetry(result);
      return;
    }
    this.attempt = 0;
    this.setPhase("done");
  }

  private scheduleRetry(result: HardcoverRebuildApplyResult): void {
    const gaps = new Set<number>();
    for (const outcome of result.outcomes) {
      if (outcome.outcome === "failed" && outcome.hardcoverBookId !== null) {
        gaps.add(outcome.hardcoverBookId);
      }
    }
    if (gaps.size === 0) {
      this.setPhase("done");
      return;
    }
    const ladder = this.deps.retryLadder ?? PROGRESS_RETRY_MS;
    const hint = result.retryAfterMs;
    const delay = hint ?? ladder[Math.min(this.attempt, ladder.length - 1)] ?? 60_000;
    if (hint === null) this.attempt += 1;
    this.cancelRetry();
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      if (this.running === null) this.launch({ onlyBooks: gaps });
    }, delay);
    this.setPhase("retrying");
  }

  private markStopped(message: string): void {
    this.cancelRetry();
    this.attempt = 0;
    this.phase = "stopped";
    this.stopped = message;
    this.push([]);
  }

  private setPhase(
    phase: HardcoverRecoveryRunPhase,
    changed: HardcoverRecoveryRunItem[] = [],
  ): void {
    this.phase = phase;
    this.push(changed);
  }

  private push(changed: HardcoverRecoveryRunItem[]): void {
    this.seq += 1;
    this.deps.emit(this.snapshot(changed));
  }

  private snapshot(items: HardcoverRecoveryRunItem[]): HardcoverRecoveryRunState {
    return {
      runId: this.runId,
      seq: this.seq,
      phase: this.phase,
      items,
      attention: this.attention,
      totals: this.totals(),
      stopped: this.stopped,
    };
  }

  private totals(): HardcoverRecoveryRunTotals | null {
    if (!this.started) return null;
    let completed = 0;
    let skipped = 0;
    let failed = 0;
    for (const item of this.items.values()) {
      if (item.state === "done") completed += 1;
      if (item.state === "skipped") skipped += 1;
      if (item.state === "failed") failed += 1;
    }
    return { completed, skipped, failed, retryAfterMs: this.retryAfterMs };
  }

  private cancelRetry(): void {
    if (this.retryTimer === null) return;
    this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  private persistDirty(): Promise<void> {
    const accountId = this.dirtyAccountId;
    if (accountId === null) return Promise.resolve();
    return this.deps.saveDirtyReads(accountId, Object.fromEntries(this.dirtyReads)).then(
      () => undefined,
      () => undefined,
    );
  }
}
