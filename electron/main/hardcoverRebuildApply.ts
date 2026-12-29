import type {
  HardcoverRebuildApplyOutcome,
  HardcoverRebuildApplyResult,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "../shared/hardcoverRebuild";
import type { HardcoverRecoveryRunItem } from "../shared/hardcoverRecoveryRun";
import {
  CHANGE_ORDER,
  DATE_CLEAR_FAILED,
  LOOKUP_FAILED,
  UNCHANGED_SINCE,
  applyEntryChange,
  applyPositionChange,
  applyStatusChange,
  clearPendingDirtyReads,
  hasChange,
  itemOutcomes,
  retryAfterOf,
  runItemOf,
  stopReason,
  type ApplyItemContext,
  type HardcoverRebuildApplyDeps,
  type ItemOutcomes,
} from "./hardcoverRebuildApplySteps";
import {
  classifyEvidence,
  parseCachedEntry,
  planPosition,
  positionFields,
  statusProposalFor,
} from "./hardcoverRebuildProjection";
import { proposedStatusFor } from "./hardcoverRebuildSource";

export type { HardcoverRebuildApplyDeps } from "./hardcoverRebuildApplySteps";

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
  /** Retry passes address only the books whose changes failed. */
  onlyBooks?: ReadonlySet<number>;
  /** The books the reader approved back by name; never a bulk resurrection. */
  approvedBooks?: ReadonlySet<number>;
  /** Extra stop condition checked with every guard (recovery revoke). */
  guard?(): Promise<void>;
  /** Live progress rows for the run view (exoshelf-8sfi.6.3). */
  onItemChange?(item: HardcoverRecoveryRunItem): void;
  deps: HardcoverRebuildApplyDeps;
}

interface ApplyRun {
  options: HardcoverRebuildApplyOptions;
  ensureCurrent(): Promise<void>;
  records: HardcoverRebuildEvidenceRecord[];
  groups: Map<number, HardcoverRebuildEvidenceRecord[]>;
  unusableUids: Set<string>;
  editionConflicts: Set<string>;
  outcomes: HardcoverRebuildApplyOutcome[];
  stopped: string | null;
  retryAfterMs: number | null;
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
  const records = await options.deps.loadEvidence();
  const { groups, unusable, editionConflicts } = classifyEvidence(records);
  const run: ApplyRun = {
    options,
    ensureCurrent: async () => {
      await options.ensureCurrent();
      await options.guard?.();
    },
    records,
    groups,
    unusableUids: new Set(unusable.map(({ record }) => record.bookUid)),
    editionConflicts,
    outcomes: [],
    stopped: null,
    retryAfterMs: null,
  };
  // A clear a previous run could not finish is retried first, before any
  // item's changes, whatever this pass will end up touching.
  for (const bookId of [...options.dirtyReads.keys()]) {
    if (run.stopped !== null) break;
    try {
      await run.ensureCurrent();
    } catch (error) {
      run.stopped = stopReason(error);
      break;
    }
    await clearPendingDirtyReads(options.deps, options.dirtyReads, bookId);
  }
  for (const item of options.preview.items) {
    if (
      options.onlyBooks !== undefined &&
      (item.hardcoverBookId === null || !options.onlyBooks.has(item.hardcoverBookId))
    ) {
      continue;
    }
    await applyItem(run, item);
  }
  const completed = run.outcomes.filter((outcome) => outcome.outcome === "completed").length;
  const skipped = run.outcomes.filter((outcome) => outcome.outcome === "skipped").length;
  const failed = run.outcomes.filter((outcome) => outcome.outcome === "failed").length;
  return {
    completed,
    skipped,
    failed,
    outcomes: run.outcomes,
    // Anything outstanding keeps a retry path without a new preview.
    retryAvailable: failed > 0 || run.stopped !== null,
    retryAfterMs: run.retryAfterMs,
    stopped: run.stopped,
  };
}

/** Keep the longest server Retry-After hint any failure carried. */
function noteRetryDelay(run: ApplyRun, error: unknown): void {
  const hint = retryAfterOf(error);
  if (hint !== null) run.retryAfterMs = Math.max(run.retryAfterMs ?? 0, hint);
}

async function applyItem(run: ApplyRun, item: HardcoverRebuildItem): Promise<void> {
  const effective = approvedAddition(run, item);
  const kinds = CHANGE_ORDER.filter((kind) => hasChange(effective, kind));
  if (kinds.length === 0) return;
  const results = itemOutcomes(
    { hardcoverBookId: effective.hardcoverBookId, titles: effective.titles },
    kinds,
    run.outcomes,
    run.options.onItemChange,
  );
  if (run.stopped !== null) {
    results.skipAll(run.stopped);
    results.flush();
    return;
  }
  try {
    await run.ensureCurrent();
  } catch (error) {
    run.stopped = stopReason(error);
    results.skipAll(run.stopped);
    results.flush();
    return;
  }
  for (const kind of kinds) {
    run.options.onItemChange?.(runItemOf(effective, kind, "active", null));
  }
  const ctx = await recheckItem(run, effective, results, effective !== item);
  if (ctx === null) {
    results.flush();
    return;
  }
  if (!(await applyEntryChange(ctx))) {
    await applyPositionChange(ctx);
    await applyStatusChange(ctx);
  }
  results.flush();
}

/**
 * The one explicit approval path (exoshelf-8sfi.6.3): a book the reader named
 * by hand may leave the excluded set and gain the changes its evidence
 * supports. Everything else keeps the exclusion untouched.
 */
function approvedAddition(run: ApplyRun, item: HardcoverRebuildItem): HardcoverRebuildItem {
  const bookId = item.hardcoverBookId;
  if (bookId === null || run.options.approvedBooks?.has(bookId) !== true) return item;
  if (item.action !== "exclude" || item.proposedStatus === null) return item;
  const uid = item.bookUids.length === 1 ? item.bookUids[0] : undefined;
  const record = uid === undefined ? undefined : run.records.find((row) => row.bookUid === uid);
  if (record === undefined) return item;
  return {
    ...item,
    action: "add-entry",
    statusProposal: statusProposalFor(null, item.proposedStatus),
    ...positionFields(planPosition(record, null, item.proposedStatus)),
  };
}

/** The recheck every change needs: fresh local evidence and a fresh lookup. */
async function recheckItem(
  run: ApplyRun,
  item: HardcoverRebuildItem,
  results: ItemOutcomes,
  explicitApproval: boolean,
): Promise<ApplyItemContext | null> {
  const { options } = run;
  const evidence = itemEvidence(run, item);
  if (evidence === null) {
    results.skipAll(UNCHANGED_SINCE);
    return null;
  }
  const { bookId, record } = evidence;
  if (!(await clearPendingDirtyReads(options.deps, options.dirtyReads, bookId))) {
    results.failAll(DATE_CLEAR_FAILED);
    return null;
  }
  let pre: HardcoverRebuildDestinationEntry[];
  try {
    pre = await options.deps.readDestination(bookId);
  } catch (error) {
    noteRetryDelay(run, error);
    results.failAll(LOOKUP_FAILED);
    return null;
  }
  if (pre.length > 1) {
    results.skipAll(UNCHANGED_SINCE);
    return null;
  }
  const preEntry = pre[0] ?? null;
  const parsedCached = record.cachedEntries.map((cached) => parseCachedEntry(cached, bookId));
  const proposedStatus = proposedStatusFor(
    record.progressPercent,
    parsedCached,
    options.destination.accountId,
    options.destination.deviceAccountId,
    options.confirmedSourceAccountId,
  );
  const entryChange = item.action === "add-entry" && item.statusProposal !== null;
  const statusChange = item.action === "fill-blank-status" && item.statusProposal !== null;
  const positionChange = item.positionProposal !== null;
  if ((entryChange || statusChange) && proposedStatus !== item.proposedStatus) {
    results.skipAll(UNCHANGED_SINCE);
    return null;
  }
  return {
    deps: options.deps,
    ensureCurrent: run.ensureCurrent,
    stop: (reason) => {
      run.stopped = reason;
    },
    noteRetryDelay: (error) => noteRetryDelay(run, error),
    dirtyReads: options.dirtyReads,
    destinationAccountId: options.destination.accountId,
    item,
    record,
    bookId,
    approvedDated: new Set(item.datedReadIds),
    parsedCached,
    proposedStatus,
    entryChange,
    statusChange,
    positionChange,
    explicitApproval,
    preEntry,
    workingEntry: preEntry,
    resolvedEntryId: null,
    results,
  };
}

/** The one usable, unconflicted record an item's changes may run against. */
function itemEvidence(
  run: ApplyRun,
  item: HardcoverRebuildItem,
): { bookId: number; record: HardcoverRebuildEvidenceRecord } | null {
  const uid = item.bookUids.length === 1 ? item.bookUids[0] : undefined;
  const bookId = item.hardcoverBookId;
  const record = uid === undefined ? undefined : run.records.find((row) => row.bookUid === uid);
  const group = bookId === null ? undefined : run.groups.get(bookId);
  if (
    record === undefined ||
    uid === undefined ||
    bookId === null ||
    run.unusableUids.has(uid) ||
    group === undefined ||
    group.length !== 1 ||
    run.editionConflicts.has(uid)
  ) {
    return null;
  }
  return { bookId, record };
}
