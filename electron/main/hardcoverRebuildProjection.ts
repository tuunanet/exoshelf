import type {
  HardcoverRebuildBlankField,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildException,
  HardcoverRebuildExceptionKind,
  HardcoverRebuildItem,
} from "../shared/hardcoverRebuild";

export function positiveId(value: unknown): number | null {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export type ParsedCachedEntry =
  | {
      accountId: number;
      kind: "match";
      status: string | null;
      userBookId: number | null;
      removedOnSite: boolean;
    }
  | { accountId: number; kind: "different"; hardcoverBookId: number }
  | {
      accountId: number;
      kind: "invalid";
      reason: "malformed" | "unknown-identity";
    };

export function parseCachedEntry(
  cached: { accountId: number; userBook: string | null },
  currentBookId: number,
): ParsedCachedEntry {
  if (typeof cached.userBook !== "string") {
    return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
  }
  try {
    const userBook = JSON.parse(cached.userBook) as {
      hardcoverBookId?: unknown;
      status?: unknown;
      userBookId?: unknown;
      removedOnSite?: unknown;
    } | null;
    if (userBook === null || typeof userBook !== "object" || Array.isArray(userBook)) {
      return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
    }
    const hardcoverBookId = positiveId(userBook.hardcoverBookId);
    if (hardcoverBookId === null) {
      return { accountId: cached.accountId, kind: "invalid", reason: "unknown-identity" };
    }
    if (hardcoverBookId !== currentBookId) {
      return { accountId: cached.accountId, kind: "different", hardcoverBookId };
    }
    let status: string | null = null;
    if (userBook.status !== undefined && userBook.status !== null) {
      if (typeof userBook.status !== "string") {
        return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
      }
      status = userBook.status.trim() === "" ? null : userBook.status;
    }
    let userBookId: number | null = null;
    if (userBook.userBookId !== undefined && userBook.userBookId !== null) {
      if (
        typeof userBook.userBookId !== "number" ||
        !Number.isSafeInteger(userBook.userBookId) ||
        userBook.userBookId <= 0
      ) {
        return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
      }
      userBookId = userBook.userBookId;
    }
    let removedOnSite = false;
    if (userBook.removedOnSite !== undefined) {
      if (typeof userBook.removedOnSite !== "boolean") {
        return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
      }
      removedOnSite = userBook.removedOnSite;
    }
    return {
      accountId: cached.accountId,
      kind: "match",
      status,
      userBookId,
      removedOnSite,
    };
  } catch {
    return { accountId: cached.accountId, kind: "invalid", reason: "malformed" };
  }
}

export function destinationDetails(
  entry: HardcoverRebuildDestinationEntry,
): Pick<
  HardcoverRebuildItem,
  "action" | "destinationEditionId" | "blankFields" | "preservedValues" | "readState"
> {
  const blankFields: HardcoverRebuildBlankField[] = [];
  const preservedValues: string[] = [];
  const statusBlank = entry.status === null || entry.status.trim() === "";
  if (statusBlank) blankFields.push("status");
  else preservedValues.push(`status: ${entry.status}`);
  if (entry.rating === null) blankFields.push("rating");
  else preservedValues.push(`rating: ${entry.rating}`);
  if (entry.editionId === null) blankFields.push("edition");
  else preservedValues.push(`edition: ${entry.editionId}`);

  let readState: HardcoverRebuildItem["readState"] = "no-read";
  if (entry.reads.length > 1) readState = "multiple-reads";
  else if (entry.reads.length === 1) {
    const read = entry.reads[0];
    readState =
      read?.progressPages === null && read?.progress === null
        ? "blank-position"
        : "populated-position";
  }
  const positioned = entry.reads.filter(
    (read) => read.progressPages !== null || read.progress !== null,
  );
  if (entry.reads.some((read) => read.progressPages === null && read.progress === null)) {
    blankFields.push("position");
  }
  for (const read of positioned) {
    preservedValues.push(
      read.progressPages !== null
        ? `position: ${read.progressPages} pages`
        : `position: ${read.progress}%`,
    );
  }
  for (const read of entry.reads) {
    if (read.startedAt !== null) {
      preservedValues.push(`started: ${read.startedAt} (read ${read.id})`);
    }
    if (read.finishedAt !== null) {
      preservedValues.push(`finished: ${read.finishedAt} (read ${read.id})`);
    }
  }
  return {
    action: statusBlank ? "fill-blank-status" : "preserve",
    destinationEditionId: entry.editionId ?? entry.reads[0]?.editionId ?? null,
    blankFields,
    preservedValues,
    readState,
  };
}

export function destinationRemoval(
  entries: ParsedCachedEntry[],
  destinationAccountId: number,
): boolean | null {
  const cached = entries.find((entry) => entry.accountId === destinationAccountId);
  if (cached === undefined || cached.kind === "different") return false;
  if (cached.kind === "invalid") return null;
  return cached.removedOnSite || cached.userBookId !== null;
}

export function excludedItem(
  bookId: number | null,
  records: HardcoverRebuildEvidenceRecord[],
  reason: string,
): HardcoverRebuildItem {
  return {
    hardcoverBookId: bookId,
    bookUids: records.map((record) => record.bookUid),
    titles: records.map((record) => record.title),
    action: "exclude",
    proposedStatus: null,
    destination: "not-checked",
    editionId: null,
    destinationEditionId: null,
    localProgressPercent: null,
    blankFields: [],
    preservedValues: [],
    readState: "not-checked",
    evidence: [],
    exclusionReason: reason,
  };
}

export function bookExclusion(
  bookId: number | null,
  records: HardcoverRebuildEvidenceRecord[],
  kind: HardcoverRebuildExceptionKind,
  message: string,
): { item: HardcoverRebuildItem; exception: HardcoverRebuildException } {
  const item = excludedItem(bookId, records, message);
  return {
    item,
    exception: {
      kind,
      hardcoverBookId: bookId,
      bookUids: item.bookUids,
      titles: item.titles,
      message,
      sourceAccountId: null,
    },
  };
}
