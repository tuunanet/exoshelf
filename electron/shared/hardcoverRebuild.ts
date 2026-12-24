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

export function isHardcoverRebuildCancelRequest(
  value: unknown,
): value is HardcoverRebuildCancelRequest {
  const record = exactRecord(value, ["previewId"]);
  return (
    record !== null &&
    typeof record.previewId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.previewId)
  );
}

export type HardcoverRebuildAction = "add-entry" | "fill-blank-status" | "preserve" | "exclude";
export type HardcoverRebuildBlankField = "status" | "rating" | "edition" | "position";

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
  };
  limitations: string[];
}

export const HARDCOVER_REBUILD_LIMITATIONS = [
  "This installed version provides a read-only preview using the existing sign-in. It does not refresh tokens, rewrite sign-in state, apply remote changes, or restore reading positions.",
  "Ratings, reviews, lists, and historical reads are not restored. Populated destination values are preserved.",
  "Current Hardcover documentation does not prove date-neutral status or read behavior. A future status write may create dated reads or journal entries, so this preview does not claim date-safe recovery.",
  "Sign-out can erase cached account statuses and removal markers. A missing entry is not proof that it was deliberately removed.",
  "This installed version checks each Hardcover book separately. Rate limits or connection failures appear as lookup exceptions, never as confirmed missing entries.",
];
