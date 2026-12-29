export type HardcoverRebuildStatus =
  | "Want to Read"
  | "Currently Reading"
  | "Read"
  | "Paused"
  | "Did Not Finish";

export interface HardcoverRebuildEvidenceRecord {
  bookUid: string;
  bookId: number;
  title: string;
  progressPercent: number | null;
  progressUpdatedAt: string | null;
  link: {
    bookUid: string;
    provider: string;
    remoteId: string;
    status: string | null;
    statusUpdatedAt: string | null;
    linkedAt: string;
    updatedAt: string;
  } | null;
  match: {
    editionId: number | null;
    facts: string | null;
    updatedAt: string | null;
  } | null;
  cachedEntries: Array<{
    accountId: number;
    userBook: string | null;
    updatedAt: string | null;
  }>;
  pendingProgress: {
    bookUid: string;
    provider: string;
    progressPercent: number;
    queuedAt: string;
  } | null;
  editionLinkBookUids: string[];
}

export interface HardcoverRebuildDestinationRead {
  id: number | null;
  progress: number | null;
  progressPages: number | null;
  editionId: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface HardcoverRebuildDestinationEntry {
  bookId: number;
  id: number | null;
  status: string | null;
  rating: number | null;
  editionId: number | null;
  reads: HardcoverRebuildDestinationRead[];
}

export interface HardcoverRebuildPreviewRequest {
  confirmedSourceAccountId?: number | null;
}

export interface HardcoverRebuildCancelRequest {
  previewId: string;
}

export type HardcoverRebuildCancelResult = "cancelled" | "stale" | "missing";

function exactRecord(value: unknown, keys: string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => keys.includes(key)) ? record : null;
}

export function isHardcoverRebuildPreviewRequest(
  value: unknown,
): value is HardcoverRebuildPreviewRequest {
  const record = exactRecord(value, ["confirmedSourceAccountId"]);
  if (record === null) return false;
  const accountId = record.confirmedSourceAccountId;
  return (
    accountId === undefined ||
    accountId === null ||
    (typeof accountId === "number" && Number.isSafeInteger(accountId) && accountId > 0)
  );
}

function isPreviewIdRequest(value: unknown): value is { previewId: string } {
  const record = exactRecord(value, ["previewId"]);
  return (
    record !== null &&
    typeof record.previewId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.previewId)
  );
}

export function isHardcoverRebuildCancelRequest(
  value: unknown,
): value is HardcoverRebuildCancelRequest {
  return isPreviewIdRequest(value);
}

/** Apply approves the summarized changes of one preview; nothing else crosses. */
export function isHardcoverRebuildApplyRequest(
  value: unknown,
): value is HardcoverRebuildApplyRequest {
  return isPreviewIdRequest(value);
}

export type HardcoverRebuildAction = "add-entry" | "fill-blank-status" | "preserve" | "exclude";
export type HardcoverRebuildBlankField = "status" | "rating" | "edition" | "position";

/** One approved position gap: the entry gains one read at `page`, without dates. */
export interface HardcoverRebuildPositionProposal {
  /** The entry to fill; null means the entry this apply creates. */
  userBookId: number | null;
  page: number;
}

/**
 * One approved entry or status change: an existing blank entry gains the
 * status, or the entry is created carrying it (userBookId null).
 */
export interface HardcoverRebuildStatusProposal {
  userBookId: number | null;
  statusId: number;
}

export interface HardcoverRebuildItem {
  hardcoverBookId: number | null;
  bookUids: string[];
  titles: string[];
  action: HardcoverRebuildAction;
  proposedStatus: HardcoverRebuildStatus | null;
  destination: "missing" | "existing" | "not-checked" | "lookup-failed";
  editionId: number | null;
  destinationEditionId: number | null;
  localProgressPercent: number | null;
  blankFields: HardcoverRebuildBlankField[];
  preservedValues: string[];
  readState: "not-checked" | "no-read" | "blank-position" | "populated-position" | "multiple-reads";
  evidence: string[];
  exclusionReason: string | null;
  statusProposal: HardcoverRebuildStatusProposal | null;
  positionProposal: HardcoverRebuildPositionProposal | null;
  positionSkipReason: string | null;
  /** Reads already dated at comparison time; real history is never cleared. */
  datedReadIds: number[];
}

export type HardcoverRebuildExceptionKind =
  | "ambiguous-evidence"
  | "deliberate-removal"
  | "lookup-failed"
  | "source-confirmation-required"
  | "source-unavailable"
  | "invalid-evidence"
  | "pending-progress";

export interface HardcoverRebuildException {
  kind: HardcoverRebuildExceptionKind;
  hardcoverBookId: number | null;
  bookUids: string[];
  titles: string[];
  message: string;
  sourceAccountId: number | null;
}

export interface HardcoverRebuildPreview {
  previewId: string;
  destination: { accountId: number; username: string | null };
  identityEpoch: number;
  items: HardcoverRebuildItem[];
  exceptions: HardcoverRebuildException[];
  totals: {
    addEntry: number;
    fillBlankStatus: number;
    preserved: number;
    excluded: number;
    exceptions: number;
    positions: number;
  };
  limitations: string[];
}

export interface HardcoverRebuildApplyRequest {
  previewId: string;
}

export type HardcoverRebuildApplyOutcomeKind = "completed" | "skipped" | "failed";
export type HardcoverRebuildChangeKind = "entry" | "status" | "position";

export interface HardcoverRebuildApplyOutcome {
  hardcoverBookId: number | null;
  titles: string[];
  change: HardcoverRebuildChangeKind;
  outcome: HardcoverRebuildApplyOutcomeKind;
  reason: string | null;
}

export interface HardcoverRebuildApplyResult {
  completed: number;
  skipped: number;
  failed: number;
  outcomes: HardcoverRebuildApplyOutcome[];
  retryAvailable: boolean;
  /** The longest server Retry-After hint from this run's failures, if any. */
  retryAfterMs: number | null;
  /** The stop reason when a run ended early; a stopped run is never finished. */
  stopped: string | null;
}

export const HARDCOVER_REBUILD_LIMITATIONS = [
  "ExoShelf suggests Currently Reading for books in progress and Read for books you’ve finished. It keeps existing Hardcover statuses.",
  "This comparison can’t restore ratings, reviews, lists or reading history.",
  "ExoShelf can add missing entries and fill missing positions from this device’s progress. It never adds reading dates.",
  "Statuses are restored without reading dates. Hardcover briefly records the change and ExoShelf clears the dates right after.",
  "Restoring a status can still raise the book’s read count on Hardcover.",
  "Signing out can clear saved statuses and details of books you removed. Check missing books before adding them back.",
  "If Hardcover is busy or offline, books we can’t check are marked as skipped.",
];
