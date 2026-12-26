import type {
  HardcoverRebuildApplyOutcome,
  HardcoverRebuildApplyResult,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildPreview,
} from "../shared/hardcoverRebuild";
import { HardcoverRequestError } from "./hardcoverClient";
import {
  classifyEvidence,
  parseCachedEntry,
  planPosition,
  positiveId,
} from "./hardcoverRebuildProjection";
import { proposedStatusFor } from "./hardcoverRebuildSource";

export interface HardcoverRebuildApplyDeps {
  loadEvidence(): Promise<HardcoverRebuildEvidenceRecord[]>;
  readDestination(bookId: number): Promise<HardcoverRebuildDestinationEntry[]>;
  insertUndatedRead(userBookId: number): Promise<number>;
  fillReadPosition(readId: number, page: number): Promise<void>;
}

export interface HardcoverRebuildApplyOptions {
  preview: HardcoverRebuildPreview;
  confirmedSourceAccountId: number | null;
  destination: { accountId: number; deviceAccountId: number | null };
  ensureCurrent(): Promise<void>;
  deps: HardcoverRebuildApplyDeps;
}

const ACCOUNT_CHANGED = "Your Hardcover account changed. Compare again.";
const UNCHANGED_SINCE = "This book changed since the comparison.";
const LOOKUP_FAILED = "Couldn’t check this book on Hardcover. Try again later.";

function isAuthLoss(error: unknown): boolean {
  return error instanceof HardcoverRequestError && (error.status === 401 || error.status === 403);
}

/**
 * Apply the approved position gaps of one comparison (exoshelf-8sfi.5). Every
 * gap is rechecked against fresh local evidence and a fresh read-only lookup
 * before its write; a read that already carries the approved page counts as
 * done, so a retry never duplicates a read whose response was lost.
 */
export async function runApply(
  options: HardcoverRebuildApplyOptions,
): Promise<HardcoverRebuildApplyResult> {
  const { preview, confirmedSourceAccountId, destination, ensureCurrent, deps } = options;
  const records = await deps.loadEvidence();
  const { groups, unusable, editionConflicts } = classifyEvidence(records);
  const unusableUids = new Set(unusable.map(({ record }) => record.bookUid));
  const outcomes: HardcoverRebuildApplyOutcome[] = [];
  let stopped: string | null = null;

  for (const item of preview.items) {
    const approved = item.positionProposal;
    if (approved === null) continue;
    const heading = {
      hardcoverBookId: item.hardcoverBookId,
      titles: item.titles,
    };
    const skip = (reason: string) => {
      outcomes.push({ ...heading, outcome: "skipped", reason });
    };
    const fail = (reason: string) => {
      outcomes.push({ ...heading, outcome: "failed", reason });
    };
    const complete = (reason: string) => {
      outcomes.push({ ...heading, outcome: "completed", reason });
    };
    if (stopped !== null) {
      skip(stopped);
      continue;
    }
    try {
      await ensureCurrent();
    } catch {
      stopped = ACCOUNT_CHANGED;
      skip(stopped);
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
      skip(UNCHANGED_SINCE);
      continue;
    }
    let entries: HardcoverRebuildDestinationEntry[];
    try {
      entries = await deps.readDestination(bookId);
    } catch {
      fail(LOOKUP_FAILED);
      continue;
    }
    const entry = entries.length === 1 ? entries[0] : undefined;
    if (entry === undefined || entry.id !== approved.userBookId) {
      skip(UNCHANGED_SINCE);
      continue;
    }
    if (entry.reads.some((read) => read.progressPages === approved.page)) {
      complete("The approved position is already on Hardcover.");
      continue;
    }
    const parsedCached = record.cachedEntries.map((cached) => parseCachedEntry(cached, bookId));
    const proposedStatus = proposedStatusFor(
      record.progressPercent,
      parsedCached,
      destination.accountId,
      destination.deviceAccountId,
      confirmedSourceAccountId,
    );
    const plan = planPosition(record, entry, proposedStatus);
    if (plan === null || plan.action !== "offer") {
      skip(plan?.action === "skip" ? plan.reason : UNCHANGED_SINCE);
      continue;
    }
    if (plan.page !== approved.page || plan.userBookId !== approved.userBookId) {
      skip(UNCHANGED_SINCE);
      continue;
    }
    const existingReadId = plan.mode === "existing-read" ? positiveId(entry.reads[0]?.id) : null;
    const targetUserBookId = approved.userBookId ?? positiveId(entry.id);
    if ((plan.mode === "existing-read" && existingReadId === null) || targetUserBookId === null) {
      skip(UNCHANGED_SINCE);
      continue;
    }
    try {
      const readId = existingReadId ?? (await deps.insertUndatedRead(targetUserBookId));
      await deps.fillReadPosition(readId, approved.page);
    } catch (error) {
      fail("Hardcover couldn’t save this position.");
      if (isAuthLoss(error)) {
        stopped = "Hardcover sign-in needs attention before more changes.";
        continue;
      }
      try {
        await ensureCurrent();
      } catch {
        stopped = ACCOUNT_CHANGED;
      }
      continue;
    }
    complete("The position was filled on Hardcover.");
  }

  const completed = outcomes.filter((outcome) => outcome.outcome === "completed").length;
  const skipped = outcomes.filter((outcome) => outcome.outcome === "skipped").length;
  const failed = outcomes.filter((outcome) => outcome.outcome === "failed").length;
  return {
    completed,
    skipped,
    failed,
    outcomes,
    // Anything still outstanding keeps a retry path: a stopped run may have
    // left approved gaps, and an auth loss is fixable without a new preview.
    retryAvailable: failed > 0 || stopped !== null,
  };
}
