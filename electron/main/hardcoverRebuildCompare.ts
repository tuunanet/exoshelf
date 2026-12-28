import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildException,
  HardcoverRebuildItem,
  HardcoverRebuildStatus,
} from "../shared/hardcoverRebuild";
import type { HardcoverRebuildDestinationResult } from "./hardcoverRebuildBatch";
import {
  cachedIdentityMessage,
  cachedStatuses,
  localStatus,
  proposedStatusFor,
} from "./hardcoverRebuildSource";
import {
  bookExclusion,
  destinationDetails,
  destinationRemoval,
  excludedItem,
  parseCachedEntry,
  planPosition,
  positionFields,
  positiveId,
  statusProposalFor,
  type ParsedCachedEntry,
} from "./hardcoverRebuildProjection";

export interface CompareDestination {
  accountId: number;
  deviceAccountId: number | null;
}

/** One book whose destination entries must be read before its item is final. */
export interface PendingDestinationRead {
  bookId: number;
  base: HardcoverRebuildItem;
  record: HardcoverRebuildEvidenceRecord;
  parsedCached: ParsedCachedEntry[];
  proposedStatus: HardcoverRebuildStatus;
  bookUids: string[];
  titles: string[];
  accountId: number;
}

export interface GroupContribution {
  items: HardcoverRebuildItem[];
  exceptions: HardcoverRebuildException[];
  pending: PendingDestinationRead | null;
}

const LOOKUP_FAILED_ITEM = "Hardcover didn’t return a result we could use.";
const LOOKUP_FAILED_MESSAGE = "Couldn’t check this book on Hardcover. Try comparing again later.";
const LINK_STATUS_ONLY_MESSAGE = "ExoShelf can’t tell which account saved this status.";
const REMOVED_MESSAGE = "You may have removed this book from Hardcover on purpose.";

/**
 * Everything one evidence group decides before its destination read: final
 * items for excluded books, or a pending read the caller must batch.
 */
export function planGroup(
  bookId: number,
  group: HardcoverRebuildEvidenceRecord[],
  editionConflicts: ReadonlySet<string>,
  destination: CompareDestination,
  confirmedSourceAccountId: number | null,
): GroupContribution {
  const items: HardcoverRebuildItem[] = [];
  const exceptions: HardcoverRebuildException[] = [];
  const bookUids = group.map((record) => record.bookUid);
  const titles = group.map((record) => record.title);
  if (group.length > 1) {
    const message =
      "Several books on this device match the same Hardcover book. Check their matches.";
    const exclusion = bookExclusion(bookId, group, "ambiguous-evidence", message);
    items.push(exclusion.item);
    exceptions.push(exclusion.exception);
    return { items, exceptions, pending: null };
  }
  const record = group[0];
  if (record === undefined) return { items, exceptions, pending: null };
  if (editionConflicts.has(record.bookUid)) {
    const message = "Check the linked editions. They match different Hardcover books.";
    const exclusion = bookExclusion(bookId, group, "ambiguous-evidence", message);
    items.push(exclusion.item);
    exceptions.push(exclusion.exception);
    return { items, exceptions, pending: null };
  }
  const percent = record.progressPercent;
  const parsedCached = record.cachedEntries.map((entry) => parseCachedEntry(entry, bookId));
  const cached = cachedStatuses(
    parsedCached,
    destination.accountId,
    destination.accountId === destination.deviceAccountId,
  );
  if (record.pendingProgress !== null) {
    exceptions.push({
      kind: "pending-progress",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message: `Progress at ${record.pendingProgress.progressPercent}% is still waiting to sync.`,
      sourceAccountId: null,
    });
  }
  for (const entry of parsedCached) {
    const message = cachedIdentityMessage(entry);
    if (message === null) continue;
    exceptions.push({
      kind: "invalid-evidence",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message,
      sourceAccountId: entry.accountId,
    });
  }
  if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) {
    const message = `Check your progress on this device. ${percent}% is outside the 0–100% range.`;
    items.push(excludedItem(bookId, group, message));
    exceptions.push({
      kind: "invalid-evidence",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message,
      sourceAccountId: null,
    });
    return { items, exceptions, pending: null };
  }
  const localProposal = localStatus(percent);
  const confirmedCached =
    confirmedSourceAccountId === null
      ? undefined
      : cached.find((entry) => entry.accountId === confirmedSourceAccountId);
  const proposedStatus = proposedStatusFor(
    percent,
    parsedCached,
    destination.accountId,
    destination.deviceAccountId,
    confirmedSourceAccountId,
  );
  const evidence = [
    ...(percent === null ? [] : [`On this device: ${Math.round(percent)}%`]),
    ...cached.map((entry) => `Saved from account #${entry.accountId}: ${entry.label}`),
  ];
  const cachedOnly = cached.length > 0 || record.link?.status != null;
  const cachedAccountIds = [...new Set(cached.map((entry) => entry.accountId))];
  const linkStatusOnly = cachedAccountIds.length === 0 && record.link?.status != null;
  const compatibleCachedStatus =
    cached.length > 0 &&
    cached.every((entry) => entry.status !== null) &&
    new Set(cached.map((entry) => entry.status)).size === 1;
  const ambiguousCachedAccounts = cachedAccountIds.length > 1 && !compatibleCachedStatus;
  if (ambiguousCachedAccounts) {
    exceptions.push({
      kind: "ambiguous-evidence",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message: "Your accounts have different saved statuses for this book.",
      sourceAccountId: null,
    });
  }
  if (localProposal === null && proposedStatus === null && linkStatusOnly) {
    exceptions.push({
      kind: "source-unavailable",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message: LINK_STATUS_ONLY_MESSAGE,
      sourceAccountId: null,
    });
  }
  if (
    localProposal === null &&
    confirmedSourceAccountId !== null &&
    proposedStatus === null &&
    !linkStatusOnly
  ) {
    const message =
      confirmedCached === undefined
        ? `No status was saved for this book from account #${confirmedSourceAccountId}.`
        : `ExoShelf doesn’t recognize the status saved from account #${confirmedSourceAccountId}.`;
    exceptions.push({
      kind: "invalid-evidence",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message,
      sourceAccountId: confirmedSourceAccountId,
    });
  }
  if (
    localProposal === null &&
    proposedStatus === null &&
    confirmedSourceAccountId === null &&
    cachedOnly
  ) {
    for (const accountId of cachedAccountIds) {
      const unavailable = accountId !== destination.deviceAccountId;
      exceptions.push({
        kind: unavailable ? "source-unavailable" : "source-confirmation-required",
        hardcoverBookId: bookId,
        bookUids,
        titles,
        message: unavailable
          ? `This device can’t verify the status saved from account #${accountId}.`
          : "Use this account only if you recognize it.",
        sourceAccountId: accountId,
      });
    }
  }
  const base: HardcoverRebuildItem = {
    hardcoverBookId: bookId,
    bookUids,
    titles,
    action: "exclude",
    proposedStatus,
    destination: "not-checked",
    editionId: positiveId(record.match?.editionId),
    destinationEditionId: null,
    localProgressPercent: percent,
    blankFields: [],
    preservedValues: [],
    readState: "not-checked",
    evidence,
    exclusionReason:
      proposedStatus === null && linkStatusOnly
        ? LINK_STATUS_ONLY_MESSAGE
        : proposedStatus === null && confirmedSourceAccountId !== null
          ? "The selected account has no usable status for this book."
          : cachedOnly
            ? "The saved status needs a verified account."
            : "No reading progress saved on this device.",
    statusProposal: null,
    positionProposal: null,
    positionSkipReason: null,
    datedReadIds: [],
  };
  if (proposedStatus === null) {
    items.push(base);
    return { items, exceptions, pending: null };
  }
  return {
    items,
    exceptions,
    pending: {
      bookId,
      base,
      record,
      parsedCached,
      proposedStatus,
      bookUids,
      titles,
      accountId: destination.accountId,
    },
  };
}

/** The read half of one book's comparison: outcome to final item. */
export function finishDestinationRead(
  pending: PendingDestinationRead,
  result: HardcoverRebuildDestinationResult | undefined,
): Pick<GroupContribution, "items" | "exceptions"> {
  const { bookId, base, record, parsedCached, proposedStatus, bookUids, titles, accountId } =
    pending;
  const items: HardcoverRebuildItem[] = [];
  const exceptions: HardcoverRebuildException[] = [];
  const entries: HardcoverRebuildDestinationEntry[] | null =
    result !== undefined && result.ok ? result.entries : null;
  if (entries === null) {
    exceptions.push({
      kind: "lookup-failed",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message: LOOKUP_FAILED_MESSAGE,
      sourceAccountId: null,
    });
    items.push({ ...base, destination: "lookup-failed", exclusionReason: LOOKUP_FAILED_ITEM });
    return { items, exceptions };
  }
  if (entries.length === 0) {
    const removed = destinationRemoval(parsedCached, accountId);
    if (removed !== false) {
      const malformed = removed === null;
      const destinationCache = parsedCached.find((entry) => entry.accountId === accountId);
      const identityMessage = destinationCache ? cachedIdentityMessage(destinationCache) : null;
      const message = malformed
        ? (identityMessage ?? "ExoShelf couldn’t check whether you removed this book.")
        : REMOVED_MESSAGE;
      items.push({ ...base, destination: "missing", exclusionReason: message });
      if (!malformed) {
        exceptions.push({
          kind: "deliberate-removal",
          hardcoverBookId: bookId,
          bookUids,
          titles,
          message,
          sourceAccountId: null,
        });
      }
    } else {
      items.push({
        ...base,
        action: "add-entry",
        destination: "missing",
        exclusionReason: null,
        statusProposal: statusProposalFor(null, proposedStatus),
        ...positionFields(planPosition(record, null, proposedStatus)),
      });
    }
    return { items, exceptions };
  }
  if (entries.length > 1) {
    const message = "Hardcover returned multiple entries for one book; no entry was selected.";
    items.push({ ...base, destination: "existing", exclusionReason: message });
    exceptions.push({
      kind: "ambiguous-evidence",
      hardcoverBookId: bookId,
      bookUids,
      titles,
      message,
      sourceAccountId: null,
    });
    return { items, exceptions };
  }
  const entry = entries[0];
  if (entry === undefined) throw new Error("Hardcover destination entry was missing.");
  items.push({
    ...base,
    ...destinationDetails(entry, proposedStatus),
    destination: "existing",
    exclusionReason: null,
    ...positionFields(planPosition(record, entry, proposedStatus)),
  });
  return { items, exceptions };
}
