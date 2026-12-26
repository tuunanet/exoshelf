import type {
  HardcoverRebuildApplyOutcome,
  HardcoverRebuildApplyResult,
  HardcoverRebuildChangeKind,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "../shared/hardcoverRebuild";
import { normalizeHardcoverStatus } from "../shared/hardcoverStatus";
import { HardcoverRequestError } from "./hardcoverClient";
import {
  classifyEvidence,
  destinationRemoval,
  parseCachedEntry,
  planPosition,
  positiveId,
} from "./hardcoverRebuildProjection";
import { proposedStatusFor } from "./hardcoverRebuildSource";
import type { CreateEntryInput } from "./hardcoverRebuildWrites";

export interface HardcoverRebuildApplyDeps {
  loadEvidence(): Promise<HardcoverRebuildEvidenceRecord[]>;
  readDestination(bookId: number): Promise<HardcoverRebuildDestinationEntry[]>;
  createEntry(input: CreateEntryInput): Promise<number>;
  updateEntryStatus(userBookId: number, statusId: number): Promise<void>;
  clearReadDates(readId: number): Promise<void>;
  insertUndatedRead(userBookId: number): Promise<number>;
  fillReadPosition(readId: number, page: number): Promise<void>;
}

export interface HardcoverRebuildApplyOptions {
  preview: HardcoverRebuildPreview;
  confirmedSourceAccountId: number | null;
  destination: { accountId: number; deviceAccountId: number | null };
  ensureCurrent(): Promise<void>;
  /**
   * Reads our own status writes dated and a clear could not finish yet
   * (exoshelf-8sfi.4). Keyed by Hardcover book; retried before anything
   * else touches the book, so a date never lingers silently.
   */
  dirtyReads: Map<number, number[]>;
  deps: HardcoverRebuildApplyDeps;
}

const ACCOUNT_CHANGED = "Your Hardcover account changed. Compare again.";
const UNCHANGED_SINCE = "This book changed since the comparison.";
const LOOKUP_FAILED = "Couldn’t check this book on Hardcover. Try again later.";
const DATED_SINCE =
  "Hardcover has reading dates ExoShelf didn’t approve, so it left this book alone.";
const DATE_CLEAR_FAILED =
  "Hardcover added a reading date ExoShelf couldn’t clear. Retry before closing this comparison.";
const REMOVED_ON_PURPOSE = "You may have removed this book from Hardcover on purpose.";
const UNCONFIRMED = "Hardcover didn’t confirm this change.";
const ENTRY_CREATED = "The entry was added to Hardcover.";
const ENTRY_ALREADY = "The entry was already on Hardcover.";
const ENTRY_FAILED = "Hardcover couldn’t add the entry.";
const STATUS_SET = "The status was restored without reading dates.";
const STATUS_ALREADY = "The status was already on Hardcover.";
const STATUS_FAILED = "Hardcover couldn’t save the status.";
const POSITION_FILLED = "The position was filled on Hardcover.";
const POSITION_ALREADY = "The approved position is already on Hardcover.";
const POSITION_FAILED = "Hardcover couldn’t save this position.";
const POSITION_NEEDS_ENTRY = "The entry wasn’t added, so ExoShelf left the position alone.";

const CHANGE_ORDER: HardcoverRebuildChangeKind[] = ["entry", "status", "position"];

function isAuthLoss(error: unknown): boolean {
  return error instanceof HardcoverRequestError && (error.status === 401 || error.status === 403);
}

function isDated(read: { startedAt: string | null; finishedAt: string | null }): boolean {
  return read.startedAt !== null || read.finishedAt !== null;
}

function normalizedStatus(status: string | null): string | null {
  if (status === null || status.trim() === "") return null;
  return normalizeHardcoverStatus(status);
}

function hasChange(item: HardcoverRebuildItem, kind: HardcoverRebuildChangeKind): boolean {
  if (kind === "position") return item.positionProposal !== null;
  if (item.statusProposal === null) return false;
  return kind === "entry" ? item.action === "add-entry" : item.action === "fill-blank-status";
}

/** The readback that confirms one entry after a write or on a retry. */
function confirmEntry(
  rows: HardcoverRebuildDestinationEntry[],
  entryId: number | null,
): HardcoverRebuildDestinationEntry | null {
  return (
    rows.find((candidate) => positiveId(candidate.id) === entryId) ??
    (rows.length === 1 ? (rows[0] ?? null) : null)
  );
}

/** Dated reads outside the approved history: never ExoShelf's to keep. */
function unapprovedDates(
  entry: HardcoverRebuildDestinationEntry | null,
  approvedDated: Set<number>,
): number[] {
  const ids: number[] = [];
  for (const read of entry?.reads ?? []) {
    const readId = positiveId(read.id);
    if (readId !== null && isDated(read) && !approvedDated.has(readId)) ids.push(readId);
  }
  return ids;
}

/**
 * Apply every change one comparison summarized (exoshelf-8sfi.4/.5): create
 * the missing entries, restore blank statuses through the write-then-clear
 * policy, and fill blank positions. Each change is rechecked against fresh
 * local evidence and a fresh read-only lookup before its write; anything
 * already in the approved state counts as done, so a retry never duplicates a
 * write whose response was lost. Status writes leave no reading dates behind:
 * the server's dated read is cleared immediately with its echo checked, and a
 * clear that cannot finish fails the change visibly and is retried first on
 * the next run.
 */
export async function runApply(
  options: HardcoverRebuildApplyOptions,
): Promise<HardcoverRebuildApplyResult> {
  const { preview, confirmedSourceAccountId, destination, ensureCurrent, dirtyReads, deps } =
    options;
  const records = await deps.loadEvidence();
  const { groups, unusable, editionConflicts } = classifyEvidence(records);
  const unusableUids = new Set(unusable.map(({ record }) => record.bookUid));
  const outcomes: HardcoverRebuildApplyOutcome[] = [];
  let stopped: string | null = null;

  for (const item of preview.items) {
    const kinds = CHANGE_ORDER.filter((kind) => hasChange(item, kind));
    if (kinds.length === 0) continue;
    const heading = {
      hardcoverBookId: item.hardcoverBookId,
      titles: item.titles,
    };
    const results = new Map<HardcoverRebuildChangeKind, HardcoverRebuildApplyOutcome>();
    const set = (
      kind: HardcoverRebuildChangeKind,
      outcome: HardcoverRebuildApplyOutcome["outcome"],
      reason: string,
    ) => {
      results.set(kind, { ...heading, change: kind, outcome, reason });
    };
    const skipAll = (reason: string) => kinds.forEach((kind) => set(kind, "skipped", reason));
    const failAll = (reason: string) => kinds.forEach((kind) => set(kind, "failed", reason));
    const flush = () => {
      for (const kind of CHANGE_ORDER) {
        const outcome = results.get(kind);
        if (outcome !== undefined) outcomes.push(outcome);
      }
    };

    if (stopped !== null) {
      skipAll(stopped);
      flush();
      continue;
    }
    try {
      await ensureCurrent();
    } catch {
      stopped = ACCOUNT_CHANGED;
      skipAll(stopped);
      flush();
      continue;
    }

    const uid = item.bookUids.length === 1 ? item.bookUids[0] : undefined;
    const bookId = item.hardcoverBookId;
    const record = uid === undefined ? undefined : records.find((row) => row.bookUid === uid);
    const group = bookId === null ? undefined : groups.get(bookId);
    if (
      record === undefined ||
      uid === undefined ||
      bookId === null ||
      unusableUids.has(uid) ||
      group === undefined ||
      group.length !== 1 ||
      editionConflicts.has(uid)
    ) {
      skipAll(UNCHANGED_SINCE);
      flush();
      continue;
    }

    // A clear a previous run could not finish is ours by construction.
    const dirty = dirtyReads.get(bookId) ?? [];
    if (dirty.length > 0) {
      let clearFailed = false;
      for (const readId of dirty) {
        try {
          await deps.clearReadDates(readId);
        } catch {
          clearFailed = true;
        }
      }
      if (clearFailed) {
        failAll(DATE_CLEAR_FAILED);
        flush();
        continue;
      }
      dirtyReads.delete(bookId);
    }

    let pre: HardcoverRebuildDestinationEntry[];
    try {
      pre = await deps.readDestination(bookId);
    } catch {
      failAll(LOOKUP_FAILED);
      flush();
      continue;
    }
    if (pre.length > 1) {
      skipAll(UNCHANGED_SINCE);
      flush();
      continue;
    }
    const preEntry = pre[0] ?? null;
    const approvedDated = new Set(item.datedReadIds);

    const parsedCached = record.cachedEntries.map((cached) => parseCachedEntry(cached, bookId));
    const proposedStatus = proposedStatusFor(
      record.progressPercent,
      parsedCached,
      destination.accountId,
      destination.deviceAccountId,
      confirmedSourceAccountId,
    );
    const entryChange = item.action === "add-entry" && item.statusProposal !== null;
    const statusChange = item.action === "fill-blank-status" && item.statusProposal !== null;
    const positionChange = item.positionProposal !== null;
    if ((entryChange || statusChange) && proposedStatus !== item.proposedStatus) {
      skipAll(UNCHANGED_SINCE);
      flush();
      continue;
    }

    /**
     * Clear every dated read outside the approved history: the reads a status
     * write of ours just dated, never the dates the comparison already saw.
     * Returns false when a clear could not finish.
     */
    const clearUnapprovedDates = async (
      entry: HardcoverRebuildDestinationEntry | null,
    ): Promise<boolean> => {
      const leftovers: number[] = [];
      for (const readId of unapprovedDates(entry, approvedDated)) {
        try {
          await deps.clearReadDates(readId);
        } catch {
          leftovers.push(readId);
        }
      }
      if (leftovers.length > 0) {
        dirtyReads.set(bookId, [...(dirtyReads.get(bookId) ?? []), ...leftovers]);
        return false;
      }
      return true;
    };
    /**
     * A write whose response was lost may still have dated a read. That date
     * is ours by construction, so it is recorded for the next run to clear
     * first; without a readback it stays unattributable and the retry refuses
     * to touch it.
     */
    const attributeLostWriteDates = async (entryId: number | null) => {
      try {
        const rows = await deps.readDestination(bookId);
        const lost = unapprovedDates(confirmEntry(rows, entryId), approvedDated);
        if (lost.length > 0) {
          dirtyReads.set(bookId, [...(dirtyReads.get(bookId) ?? []), ...lost]);
        }
      } catch {
        // The retry's readback-dedupe reports the date instead of guessing.
      }
    };
    const onWriteError = async (error: unknown) => {
      if (isAuthLoss(error)) {
        stopped = "Hardcover sign-in needs attention before more changes.";
        return;
      }
      try {
        await ensureCurrent();
      } catch {
        stopped = ACCOUNT_CHANGED;
      }
    };

    let resolvedEntryId: number | null = null;
    let workingEntry: HardcoverRebuildDestinationEntry | null = preEntry;

    if (entryChange && item.statusProposal !== null && bookId !== null) {
      const statusId = item.statusProposal.statusId;
      const editionId = positiveId(item.editionId);
      if (preEntry === null) {
        if (destinationRemoval(parsedCached, destination.accountId) !== false) {
          set("entry", "skipped", REMOVED_ON_PURPOSE);
          if (positionChange) set("position", "skipped", POSITION_NEEDS_ENTRY);
          flush();
          continue;
        }
        try {
          resolvedEntryId = await deps.createEntry({ bookId, statusId, editionId });
        } catch (error) {
          set("entry", "failed", ENTRY_FAILED);
          if (positionChange) set("position", "skipped", POSITION_NEEDS_ENTRY);
          await attributeLostWriteDates(null);
          await onWriteError(error);
          flush();
          continue;
        }
        let post: HardcoverRebuildDestinationEntry[];
        try {
          post = await deps.readDestination(bookId);
        } catch {
          set("entry", "failed", UNCONFIRMED);
          if (positionChange) set("position", "skipped", LOOKUP_FAILED);
          await attributeLostWriteDates(resolvedEntryId);
          flush();
          continue;
        }
        workingEntry = confirmEntry(post, resolvedEntryId);
        if (workingEntry === null) {
          set("entry", "failed", UNCONFIRMED);
          if (positionChange) set("position", "skipped", LOOKUP_FAILED);
          flush();
          continue;
        }
        if (await clearUnapprovedDates(workingEntry)) {
          set("entry", "completed", ENTRY_CREATED);
        } else {
          set("entry", "failed", DATE_CLEAR_FAILED);
        }
      } else {
        const statusMatches =
          normalizedStatus(preEntry.status) === normalizedStatus(item.proposedStatus);
        const editionMatches = editionId === null || positiveId(preEntry.editionId) === editionId;
        if (!statusMatches || !editionMatches) {
          skipAll(UNCHANGED_SINCE);
          flush();
          continue;
        }
        resolvedEntryId = positiveId(preEntry.id);
        // Dates ExoShelf cannot attribute to its own write are real history.
        if (unapprovedDates(preEntry, approvedDated).length > 0) {
          set("entry", "skipped", DATED_SINCE);
        } else {
          set("entry", "completed", ENTRY_ALREADY);
        }
      }
    }

    if (positionChange && item.positionProposal !== null) {
      const approved = item.positionProposal;
      const expectedId = entryChange ? resolvedEntryId : approved.userBookId;
      const targetId = positiveId(workingEntry?.id ?? null);
      const finish = (outcome: "completed" | "skipped" | "failed", reason: string) =>
        set("position", outcome, reason);
      if (
        workingEntry === null ||
        expectedId === null ||
        targetId === null ||
        targetId !== expectedId
      ) {
        finish("skipped", UNCHANGED_SINCE);
      } else if (workingEntry.reads.some((read) => read.progressPages === approved.page)) {
        finish("completed", POSITION_ALREADY);
      } else {
        const plan = planPosition(record, workingEntry, proposedStatus);
        if (plan === null || plan.action !== "offer") {
          finish("skipped", plan?.action === "skip" ? plan.reason : UNCHANGED_SINCE);
        } else if (plan.page !== approved.page || plan.userBookId !== expectedId) {
          finish("skipped", UNCHANGED_SINCE);
        } else {
          const existingReadId =
            plan.mode === "existing-read" ? positiveId(workingEntry.reads[0]?.id) : null;
          if (plan.mode === "existing-read" && existingReadId === null) {
            finish("skipped", UNCHANGED_SINCE);
          } else {
            try {
              const readId = existingReadId ?? (await deps.insertUndatedRead(expectedId));
              await deps.fillReadPosition(readId, approved.page);
              finish("completed", POSITION_FILLED);
            } catch (error) {
              finish("failed", POSITION_FAILED);
              await onWriteError(error);
            }
          }
        }
      }
    }

    if (statusChange && item.statusProposal !== null && bookId !== null) {
      const approved = item.statusProposal;
      const approvedId = approved.userBookId;
      const finish = (outcome: "completed" | "skipped" | "failed", reason: string) =>
        set("status", outcome, reason);
      const entryId = positiveId(preEntry?.id ?? null);
      if (preEntry === null || approvedId === null || entryId !== approvedId) {
        finish("skipped", UNCHANGED_SINCE);
      } else {
        const current = normalizedStatus(preEntry.status);
        const approvedStatus = normalizedStatus(item.proposedStatus);
        if (current !== null && current !== approvedStatus) {
          finish("skipped", UNCHANGED_SINCE);
        } else if (current !== null) {
          // Dates ExoShelf cannot attribute to its own write are real history.
          if (unapprovedDates(preEntry, approvedDated).length > 0) {
            finish("skipped", DATED_SINCE);
          } else {
            finish("completed", STATUS_ALREADY);
          }
        } else if (unapprovedDates(preEntry, approvedDated).length > 0) {
          // Someone dated reads meanwhile; their history stays untouched.
          finish("skipped", DATED_SINCE);
        } else {
          try {
            await deps.updateEntryStatus(approvedId, approved.statusId);
          } catch (error) {
            finish("failed", STATUS_FAILED);
            await attributeLostWriteDates(entryId);
            await onWriteError(error);
            flush();
            continue;
          }
          let post: HardcoverRebuildDestinationEntry[];
          try {
            post = await deps.readDestination(bookId);
          } catch {
            finish("failed", UNCONFIRMED);
            await attributeLostWriteDates(entryId);
            flush();
            continue;
          }
          const postEntry = confirmEntry(post, entryId);
          if (postEntry === null) {
            finish("failed", UNCONFIRMED);
          } else if (await clearUnapprovedDates(postEntry)) {
            finish("completed", STATUS_SET);
          } else {
            finish("failed", DATE_CLEAR_FAILED);
          }
        }
      }
    }

    flush();
  }

  const completed = outcomes.filter((outcome) => outcome.outcome === "completed").length;
  const skipped = outcomes.filter((outcome) => outcome.outcome === "skipped").length;
  const failed = outcomes.filter((outcome) => outcome.outcome === "failed").length;
  return {
    completed,
    skipped,
    failed,
    outcomes,
    // Anything outstanding keeps a retry path without a new preview.
    retryAvailable: failed > 0 || stopped !== null,
  };
}
