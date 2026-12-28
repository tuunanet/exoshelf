import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildPreview,
} from "../shared/hardcoverRebuild";
import type { HardcoverRecoveryConsent, HardcoverStatus } from "../shared/hardcoverStatus";
import { PROGRESS_RETRY_MS } from "./hardcoverProgress";

/** One apply pass's runner-side inputs. */
export interface HardcoverRecoveryApplyOptions {
  dirtyReads: Map<number, number[]>;
  onlyBooks?: ReadonlySet<number>;
  guard(): Promise<void>;
}

export interface HardcoverRecoveryDeps {
  readStatus(): Promise<HardcoverStatus>;
  recordConsent(): Promise<HardcoverStatus>;
  clearConsent(): Promise<HardcoverStatus>;
  loadDirtyReads(accountId: number): Promise<Record<number, number[]>>;
  saveDirtyReads(accountId: number, reads: Record<number, number[]>): Promise<void>;
  preview(): Promise<HardcoverRebuildPreview>;
  apply(
    previewId: string,
    options: HardcoverRecoveryApplyOptions,
  ): Promise<HardcoverRebuildApplyResult>;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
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
 * The hands-off recovery run (exoshelf-8sfi.6.1): one consent per recovery
 * event, then entries, statuses and date-free positions apply without any
 * per-book confirmation. Failed changes retry in-session on a backoff ladder;
 * a restart resumes only the outstanding gaps while the consent record is
 * live. Every pass re-derives its plan from local evidence and the apply
 * layer's readback dedupe, so a lost response never duplicates an entry or a
 * read. Sign-out, an account change, the switch going off or a revoke stop
 * the run at its next guard and cancel the retries.
 */
export class HardcoverRecoveryEngine {
  private running: Promise<void> | null = null;
  private kickPending = false;
  private retryTimer: unknown = null;
  private attempt = 0;
  private dirtyAccountId: number | null = null;
  private readonly dirtyReads: TrackedDirtyReads;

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
    this.cancelRetry();
    return this.deps.clearConsent();
  }

  /** Resume outstanding gaps; a no-op while the consent record is not live. */
  start(): void {
    this.kick();
  }

  handleEvent(name: string): void {
    if (name === "hardcover-settings-changed") this.kick();
  }

  private kick(): void {
    if (this.running !== null) {
      // A change during a pass (the startup probe re-stamp invalidates the
      // plan) settles as a re-run; the dedupe keeps finished writes single.
      this.kickPending = true;
      return;
    }
    this.cancelRetry();
    this.attempt = 0;
    this.launch();
  }

  private launch(onlyBooks?: ReadonlySet<number>): void {
    this.running = this.runPass(onlyBooks)
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
        if (this.kickPending) {
          this.kickPending = false;
          this.kick();
        }
      });
  }

  private async runPass(onlyBooks?: ReadonlySet<number>): Promise<void> {
    const status = await this.deps.readStatus();
    const target = liveRecoveryTarget(status);
    if (target === null) return;
    this.dirtyAccountId = target;
    this.dirtyReads.replace(await this.deps.loadDirtyReads(target));
    let preview: HardcoverRebuildPreview;
    try {
      preview = await this.deps.preview();
    } catch {
      return;
    }
    let result: HardcoverRebuildApplyResult;
    try {
      result = await this.deps.apply(preview.previewId, {
        dirtyReads: this.dirtyReads,
        guard: this.guard,
        ...(onlyBooks === undefined ? {} : { onlyBooks }),
      });
    } catch {
      return;
    }
    await this.persistDirty();
    if (result.failed > 0) {
      this.scheduleRetry(result);
    } else {
      this.attempt = 0;
    }
  }

  private readonly guard = async (): Promise<void> => {
    const status = await this.deps.readStatus();
    if (liveRecoveryTarget(status) === null) {
      throw new Error("Recovery consent was revoked.");
    }
  };

  private scheduleRetry(result: HardcoverRebuildApplyResult): void {
    const gaps = new Set<number>();
    for (const outcome of result.outcomes) {
      if (outcome.outcome === "failed" && outcome.hardcoverBookId !== null) {
        gaps.add(outcome.hardcoverBookId);
      }
    }
    if (gaps.size === 0) return;
    const ladder = this.deps.retryLadder ?? PROGRESS_RETRY_MS;
    const hint = result.retryAfterMs;
    const delay = hint ?? ladder[Math.min(this.attempt, ladder.length - 1)] ?? 60_000;
    if (hint === null) this.attempt += 1;
    this.cancelRetry();
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      if (this.running === null) {
        this.launch(gaps);
      }
    }, delay);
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
