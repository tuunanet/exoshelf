import type { HardcoverRebuildChangeKind, HardcoverRebuildExceptionKind } from "./hardcoverRebuild";

/**
 * The reader-facing state of one hands-off recovery run (exoshelf-8sfi.6.3).
 * Main owns it; the `hardcover-recovery-run` event carries updates whose
 * `items` hold only the changed rows, and the read channel returns the full
 * list. Both merge by `key`, so a late subscriber still sees every row.
 */
export type HardcoverRecoveryRunPhase = "comparing" | "applying" | "retrying" | "done" | "stopped";

const PHASE_ACTIVE: Record<HardcoverRecoveryRunPhase, boolean> = {
  comparing: true,
  applying: true,
  retrying: true,
  done: false,
  stopped: false,
};

export function isRecoveryRunActive(run: Pick<HardcoverRecoveryRunState, "phase"> | null): boolean {
  return run !== null && PHASE_ACTIVE[run.phase];
}

export type HardcoverRecoveryItemState = "pending" | "active" | "done" | "skipped" | "failed";

export interface HardcoverRecoveryRunItem {
  /** `${hardcoverBookId}:${change}`: one planned change of one book. */
  key: string;
  hardcoverBookId: number | null;
  titles: string[];
  change: HardcoverRebuildChangeKind;
  state: HardcoverRecoveryItemState;
  reason: string | null;
}

/**
 * One book the run did not add, waiting for an explicit per-item decision:
 * a deliberate removal or an entry the checks could not confirm.
 */
export interface HardcoverRecoveryAttentionItem {
  hardcoverBookId: number | null;
  titles: string[];
  kind: HardcoverRebuildExceptionKind;
  message: string;
  sourceAccountId: number | null;
  /** An "Add anyway" approval may add this book back. */
  addable: boolean;
  /** A retry may re-check this book. */
  checkable: boolean;
}

export interface HardcoverRecoveryRunTotals {
  completed: number;
  skipped: number;
  failed: number;
  /** The longest server Retry-After hint outstanding failures carried. */
  retryAfterMs: number | null;
}

export interface HardcoverRecoveryRunState {
  runId: number;
  seq: number;
  phase: HardcoverRecoveryRunPhase;
  items: HardcoverRecoveryRunItem[];
  attention: HardcoverRecoveryAttentionItem[];
  totals: HardcoverRecoveryRunTotals | null;
  /** Why the run stopped early; never shown as a finished run when set. */
  stopped: string | null;
}

export function recoveryItemKey(
  hardcoverBookId: number | null,
  change: HardcoverRebuildChangeKind,
): string {
  return `${hardcoverBookId ?? "unknown"}:${change}`;
}

/** The multiplexed `exoshelf:event` name carrying run updates. */
export const HARDCOVER_RECOVERY_RUN_EVENT = "hardcover-recovery-run";

/**
 * The per-item approvals: exactly one book per call, so a removal is only
 * ever resurrected by its own explicit click (exoshelf-8sfi.6.3).
 */
export interface HardcoverRecoveryBookRequest {
  hardcoverBookId: number;
}

export interface HardcoverRecoveryRetryRequest {
  hardcoverBookId?: number;
}

export interface HardcoverRecoverySourceRequest {
  sourceAccountId: number;
}

export function isHardcoverRecoveryBookRequest(
  value: unknown,
): value is HardcoverRecoveryBookRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== "hardcoverBookId") return false;
  const id = record.hardcoverBookId;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

/** The retry request names one book, or nothing for every outstanding gap. */
export function isHardcoverRecoveryRetryRequest(
  value: unknown,
): value is HardcoverRecoveryRetryRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.keys(value).length === 0 || isHardcoverRecoveryBookRequest(value);
}

export function isHardcoverRecoverySourceRequest(
  value: unknown,
): value is HardcoverRecoverySourceRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !("sourceAccountId" in record)) return false;
  const id = record.sourceAccountId;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

export function canConfirmSource(issue: {
  kind: HardcoverRebuildExceptionKind;
  sourceAccountId: number | null;
}): boolean {
  return (
    issue.kind === "source-confirmation-required" &&
    issue.sourceAccountId !== null &&
    issue.sourceAccountId > 0
  );
}
