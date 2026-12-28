import type {
  HardcoverRebuildBlankField,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildException,
  HardcoverRebuildExceptionKind,
  HardcoverRebuildItem,
  HardcoverRebuildPositionProposal,
  HardcoverRebuildStatus,
} from "../shared/hardcoverRebuild";
import { pageForPercent } from "../shared/hardcoverPosition";
import { normalizeHardcoverStatus } from "../shared/hardcoverStatus";
import { matchedEdition } from "./hardcoverRebuildEditions";
import { positiveId } from "./hardcoverRebuildIds";
import { statusIdOf } from "./hardcoverProgressRows";

export { positiveId } from "./hardcoverRebuildIds";

/** The approved status change: an existing blank entry, or an entry to create. */
export function statusProposalFor(
  userBookId: number | null,
  proposedStatus: HardcoverRebuildStatus | null,
): HardcoverRebuildItem["statusProposal"] {
  const statusId = proposedStatus === null ? null : statusIdOf(proposedStatus);
  return statusId === null ? null : { userBookId, statusId };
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
  proposedStatus: HardcoverRebuildStatus | null,
): Pick<
  HardcoverRebuildItem,
  | "action"
  | "destinationEditionId"
  | "blankFields"
  | "preservedValues"
  | "readState"
  | "statusProposal"
  | "datedReadIds"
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
  const datedReadIds = entry.reads
    .filter((read) => read.startedAt !== null || read.finishedAt !== null)
    .map((read) => read.id)
    .filter((id): id is number => id !== null);
  return {
    action: statusBlank ? "fill-blank-status" : "preserve",
    destinationEditionId: entry.editionId ?? entry.reads[0]?.editionId ?? null,
    blankFields,
    preservedValues,
    readState,
    statusProposal: statusBlank ? statusProposalFor(entry.id, proposedStatus) : null,
    datedReadIds,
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
    statusProposal: null,
    positionProposal: null,
    positionSkipReason: null,
    datedReadIds: [],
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

function matchBookId(record: HardcoverRebuildEvidenceRecord): {
  id: number | null;
  malformed: boolean;
} {
  const match = record.match;
  if (match === null || match.facts === null) return { id: null, malformed: false };
  if (typeof match.facts !== "string") return { id: null, malformed: true };
  let facts: unknown;
  try {
    facts = JSON.parse(match.facts);
  } catch {
    return { id: null, malformed: true };
  }
  if (facts === null || typeof facts !== "object" || Array.isArray(facts)) {
    return { id: null, malformed: true };
  }
  const raw = (facts as { hardcoverBookId?: unknown }).hardcoverBookId;
  if (raw === undefined || raw === null) return { id: null, malformed: false };
  const id = positiveId(raw);
  return id === null ? { id: null, malformed: true } : { id, malformed: false };
}

function linkBookId(record: HardcoverRebuildEvidenceRecord): {
  id: number | null;
  malformed: boolean;
} {
  if (record.link === null) return { id: null, malformed: false };
  const id = positiveId(record.link.remoteId);
  return id === null ? { id: null, malformed: true } : { id, malformed: false };
}

export interface BookIdentity {
  bookId: number | null;
  mismatched: boolean;
  malformed: boolean;
}

export function classifyBookIdentity(record: HardcoverRebuildEvidenceRecord): BookIdentity {
  const link = linkBookId(record);
  const match = matchBookId(record);
  const malformed = link.malformed || match.malformed;
  const mismatched = !malformed && link.id !== null && match.id !== null && link.id !== match.id;
  return {
    bookId: malformed ? null : (link.id ?? match.id),
    mismatched,
    malformed,
  };
}

export interface EvidenceClassification {
  identities: Map<string, BookIdentity>;
  groups: Map<number, HardcoverRebuildEvidenceRecord[]>;
  unusable: Array<{ record: HardcoverRebuildEvidenceRecord; identity: BookIdentity }>;
  editionConflicts: Set<string>;
}

/** Group evidence by Hardcover book and flag the records no write may touch. */
export function classifyEvidence(
  records: HardcoverRebuildEvidenceRecord[],
): EvidenceClassification {
  const identities = new Map<string, BookIdentity>();
  const groups = new Map<number, HardcoverRebuildEvidenceRecord[]>();
  const unusable: EvidenceClassification["unusable"] = [];
  for (const record of records) {
    const identity = classifyBookIdentity(record);
    identities.set(record.bookUid, identity);
    if (identity.mismatched || identity.malformed || identity.bookId === null) {
      unusable.push({ record, identity });
      continue;
    }
    const group = groups.get(identity.bookId) ?? [];
    group.push(record);
    groups.set(identity.bookId, group);
  }
  const editionConflicts = new Set<string>();
  for (const record of records) {
    const identity = identities.get(record.bookUid);
    if (
      identity === undefined ||
      identity.mismatched ||
      identity.malformed ||
      identity.bookId === null
    ) {
      continue;
    }
    for (const linkedUid of record.editionLinkBookUids) {
      const linked = identities.get(linkedUid);
      if (
        linked !== undefined &&
        !linked.mismatched &&
        !linked.malformed &&
        linked.bookId !== null &&
        linked.bookId !== identity.bookId
      ) {
        editionConflicts.add(record.bookUid);
        editionConflicts.add(linkedUid);
      }
    }
  }
  return { identities, groups, unusable, editionConflicts };
}

export type PositionPlan =
  | {
      action: "offer";
      userBookId: number | null;
      page: number;
      mode: "new-entry" | "new-read" | "existing-read";
    }
  | { action: "skip"; reason: string };

export function positionFields(
  plan: PositionPlan | null,
): Pick<HardcoverRebuildItem, "positionProposal" | "positionSkipReason"> {
  if (plan === null) return { positionProposal: null, positionSkipReason: null };
  if (plan.action === "skip") return { positionProposal: null, positionSkipReason: plan.reason };
  const proposal: HardcoverRebuildPositionProposal = {
    userBookId: plan.userBookId,
    page: plan.page,
  };
  return { positionProposal: proposal, positionSkipReason: null };
}

const POSITION_STATUSES = new Set<HardcoverRebuildStatus>(["Currently Reading", "Paused"]);

function skipPosition(reason: string): PositionPlan {
  return { action: "skip", reason };
}

type StartGate = { percent: number } | { skip: string } | { stop: true };

/** Local progress is the only start: known and unfinished. */
function progressGate(percent: number | null): StartGate {
  if (percent === null || !Number.isFinite(percent) || percent <= 0) return { stop: true };
  if (percent >= 100) {
    return { skip: "ExoShelf doesn’t know the finishing date, so it won’t add this position." };
  }
  return { percent };
}

/** Positions ride only the in-progress suggestions. */
function proposalSkip(proposedStatus: HardcoverRebuildStatus | null): string | null {
  if (proposedStatus === null || !POSITION_STATUSES.has(proposedStatus)) {
    return "ExoShelf fills positions only for books it suggests as Currently Reading or Paused.";
  }
  return null;
}

/** Hardcover's own status must be blank or in progress before a position lands. */
function destinationStatusSkip(entry: HardcoverRebuildDestinationEntry | null): string | null {
  if (entry === null) return null;
  const rawStatus = entry.status === null || entry.status.trim() === "" ? null : entry.status;
  const destinationStatus = rawStatus === null ? null : normalizeHardcoverStatus(rawStatus);
  if (rawStatus !== null && destinationStatus !== "reading" && destinationStatus !== "paused") {
    return `Hardcover marks this book as ${rawStatus}, so ExoShelf won’t fill the position.`;
  }
  return null;
}

/** Several sessions mean there is no one session ExoShelf may pick. */
function crowdedSessionsSkip(entry: HardcoverRebuildDestinationEntry | null): string | null {
  if (entry !== null && entry.reads.length > 1) {
    return "Hardcover has several reading sessions for this book, so ExoShelf won’t pick one.";
  }
  return null;
}

type DestinationRead = HardcoverRebuildDestinationEntry["reads"][number];

/** Any position at all, zero included, leaves nothing to fill. */
function positionFilled(read: DestinationRead | null): boolean {
  return read !== null && (read.progressPages !== null || read.progress !== null);
}

/** A session with dates is history ExoShelf never writes through. */
function datedSessionSkip(read: DestinationRead | null): string | null {
  if (read !== null && (read.startedAt !== null || read.finishedAt !== null)) {
    return "The blank reading session on Hardcover already has dates, so ExoShelf leaves it alone.";
  }
  return null;
}

type MatchedPages = { pages: number; editionId: number } | { skip: string };

/** The matched edition's page count, or why no position can be planned. */
function matchedPages(record: HardcoverRebuildEvidenceRecord): MatchedPages {
  if (record.match === null || record.match.facts === null) {
    return { skip: "ExoShelf can’t tell which edition of this book it matched." };
  }
  let factsValue: unknown;
  try {
    factsValue = JSON.parse(record.match.facts);
  } catch {
    return { skip: "ExoShelf couldn’t read the saved book details." };
  }
  const edition = matchedEdition(factsValue, positiveId(record.match.editionId));
  if (edition === null) {
    return { skip: "ExoShelf can’t tell which edition of this book it matched." };
  }
  if (edition.audio) return { skip: "Audiobooks have no page position to fill." };
  if (edition.pages === null) return { skip: "ExoShelf can’t tell how long this edition is." };
  return { pages: edition.pages, editionId: edition.id };
}

/** The position must belong to the matched edition, never a different one. */
function destinationEditionSkip(
  entry: HardcoverRebuildDestinationEntry | null,
  read: DestinationRead | null,
  editionId: number,
): string | null {
  if (entry === null) return null;
  const readEdition = read === null ? null : positiveId(read.editionId);
  const entryEdition = positiveId(entry.editionId);
  const destinationEdition = entryEdition ?? readEdition;
  if (
    (entryEdition !== null && readEdition !== null && entryEdition !== readEdition) ||
    destinationEdition === null
  ) {
    return "ExoShelf can’t tell which edition this position would belong to on Hardcover.";
  }
  if (destinationEdition !== editionId) {
    return "Hardcover has a different edition of this book, so ExoShelf won’t fill the position.";
  }
  return null;
}

/** The offer to make, or why the destination entry is unusable. */
function offerFor(
  entry: HardcoverRebuildDestinationEntry | null,
  read: DestinationRead | null,
  page: number,
): PositionPlan {
  if (entry === null) return { action: "offer", userBookId: null, page, mode: "new-entry" };
  const userBookId = positiveId(entry.id);
  if (userBookId === null) {
    return skipPosition("ExoShelf couldn’t use the Hardcover entry for this book.");
  }
  return { action: "offer", userBookId, page, mode: read === null ? "new-read" : "existing-read" };
}

/**
 * The one position gap this evidence may fill: an in-progress book on a
 * compatible non-audio edition with pages, whose destination keeps no position
 * and no dates. A null entry is the entry an approved apply creates. Nothing
 * here may invent history: positions ride undated reads (exoshelf-8sfi.5).
 */
export function planPosition(
  record: HardcoverRebuildEvidenceRecord,
  entry: HardcoverRebuildDestinationEntry | null,
  proposedStatus: HardcoverRebuildStatus | null,
): PositionPlan | null {
  const start = progressGate(record.progressPercent);
  if ("stop" in start) return null;
  if ("skip" in start) return skipPosition(start.skip);
  const read = entry?.reads[0] ?? null;
  const skip =
    proposalSkip(proposedStatus) ?? destinationStatusSkip(entry) ?? crowdedSessionsSkip(entry);
  if (skip !== null) return skipPosition(skip);
  if (positionFilled(read)) return null;
  const datedSkip = datedSessionSkip(read);
  if (datedSkip !== null) return skipPosition(datedSkip);
  const matched = matchedPages(record);
  if ("skip" in matched) return skipPosition(matched.skip);
  const editionSkip = destinationEditionSkip(entry, read, matched.editionId);
  if (editionSkip !== null) return skipPosition(editionSkip);
  const page = pageForPercent(start.percent, matched.pages, false);
  if (page === null) return skipPosition("ExoShelf can’t tell how long this edition is.");
  return offerFor(entry, read, page);
}
