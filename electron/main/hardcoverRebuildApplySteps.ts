import type {
  HardcoverRebuildApplyOutcome,
  HardcoverRebuildApplyOutcomeKind,
  HardcoverRebuildChangeKind,
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildItem,
  HardcoverRebuildStatus,
} from "../shared/hardcoverRebuild";
import {
  recoveryItemKey,
  type HardcoverRecoveryItemState,
  type HardcoverRecoveryRunItem,
} from "../shared/hardcoverRecoveryRun";
import { normalizeHardcoverStatus } from "../shared/hardcoverStatus";
import { HardcoverRequestError } from "./hardcoverClient";
import {
  destinationRemoval,
  planPosition,
  positiveId,
  type ParsedCachedEntry,
  type PositionPlan,
} from "./hardcoverRebuildProjection";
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

/** One preview item under apply, with everything its changes recheck against. */
export interface ApplyItemContext {
  deps: HardcoverRebuildApplyDeps;
  ensureCurrent(): Promise<void>;
  stop(reason: string): void;
  noteRetryDelay(error: unknown): void;
  dirtyReads: Map<number, number[]>;
  destinationAccountId: number;
  item: HardcoverRebuildItem;
  record: HardcoverRebuildEvidenceRecord;
  bookId: number;
  approvedDated: Set<number>;
  parsedCached: ParsedCachedEntry[];
  proposedStatus: HardcoverRebuildStatus | null;
  entryChange: boolean;
  statusChange: boolean;
  positionChange: boolean;
  /** The reader approved this book's addition back by name (exoshelf-8sfi.6.3). */
  explicitApproval: boolean;
  preEntry: HardcoverRebuildDestinationEntry | null;
  workingEntry: HardcoverRebuildDestinationEntry | null;
  resolvedEntryId: number | null;
  results: ItemOutcomes;
}

/** Per-change outcome accounting for one item, flushed in the canonical order. */
export interface ItemOutcomes {
  set(
    kind: HardcoverRebuildChangeKind,
    outcome: HardcoverRebuildApplyOutcomeKind,
    reason: string,
  ): void;
  skipAll(reason: string): void;
  failAll(reason: string): void;
  flush(): void;
}

export const CHANGE_ORDER: HardcoverRebuildChangeKind[] = ["entry", "status", "position"];

const ITEM_STATE: Record<HardcoverRebuildApplyOutcomeKind, HardcoverRecoveryItemState> = {
  completed: "done",
  skipped: "skipped",
  failed: "failed",
};

/** One progress row: a planned change of one book in one run state. */
export function runItemOf(
  heading: Pick<HardcoverRebuildItem, "hardcoverBookId" | "titles">,
  change: HardcoverRebuildChangeKind,
  state: HardcoverRecoveryItemState,
  reason: string | null,
): HardcoverRecoveryRunItem {
  return {
    key: recoveryItemKey(heading.hardcoverBookId, change),
    hardcoverBookId: heading.hardcoverBookId,
    titles: heading.titles,
    change,
    state,
    reason,
  };
}

export const ACCOUNT_CHANGED = "Your Hardcover account changed. Compare again.";

/** The stop reason one thrown guard carries, or the account-change default. */
export function stopReason(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : ACCOUNT_CHANGED;
}
export const UNCHANGED_SINCE = "This book changed since the comparison.";
export const LOOKUP_FAILED = "Couldn’t check this book on Hardcover. Try again later.";
export const DATE_CLEAR_FAILED =
  "Hardcover added a reading date ExoShelf couldn’t clear. Retry before closing this comparison.";
const AUTH_NEEDS_ATTENTION = "Hardcover sign-in needs attention before more changes.";
const DATED_SINCE =
  "Hardcover has reading dates ExoShelf didn’t approve, so it left this book alone.";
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

export function hasChange(item: HardcoverRebuildItem, kind: HardcoverRebuildChangeKind): boolean {
  if (kind === "position") return item.positionProposal !== null;
  if (item.statusProposal === null) return false;
  return kind === "entry" ? item.action === "add-entry" : item.action === "fill-blank-status";
}

export function itemOutcomes(
  heading: Pick<HardcoverRebuildItem, "hardcoverBookId" | "titles">,
  kinds: HardcoverRebuildChangeKind[],
  sink: HardcoverRebuildApplyOutcome[],
  onItem?: (item: HardcoverRecoveryRunItem) => void,
): ItemOutcomes {
  const results = new Map<HardcoverRebuildChangeKind, HardcoverRebuildApplyOutcome>();
  const set = (
    kind: HardcoverRebuildChangeKind,
    outcome: HardcoverRebuildApplyOutcomeKind,
    reason: string,
  ) => {
    results.set(kind, { ...heading, change: kind, outcome, reason });
    onItem?.(runItemOf(heading, kind, ITEM_STATE[outcome], reason));
  };
  return {
    set,
    skipAll: (reason) => kinds.forEach((kind) => set(kind, "skipped", reason)),
    failAll: (reason) => kinds.forEach((kind) => set(kind, "failed", reason)),
    flush: () => {
      for (const kind of CHANGE_ORDER) {
        const outcome = results.get(kind);
        if (outcome !== undefined) sink.push(outcome);
      }
    },
  };
}

function isAuthLoss(error: unknown): boolean {
  return error instanceof HardcoverRequestError && (error.status === 401 || error.status === 403);
}

/** The server's own Retry-After hint from a failed request, when it sent one. */
export function retryAfterOf(error: unknown): number | null {
  return error instanceof HardcoverRequestError && error.retryAfterMs !== null
    ? Math.max(error.retryAfterMs, 0)
    : null;
}

function isDated(read: { startedAt: string | null; finishedAt: string | null }): boolean {
  return read.startedAt !== null || read.finishedAt !== null;
}

function normalizedStatus(status: string | null): string | null {
  if (status === null || status.trim() === "") return null;
  return normalizeHardcoverStatus(status);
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

/** True when every clear a previous run left behind has now finished. */
export async function clearPendingDirtyReads(
  deps: HardcoverRebuildApplyDeps,
  dirtyReads: Map<number, number[]>,
  bookId: number,
): Promise<boolean> {
  // A clear a previous run could not finish is ours by construction.
  const dirty = dirtyReads.get(bookId) ?? [];
  if (dirty.length === 0) return true;
  let clearFailed = false;
  for (const readId of dirty) {
    try {
      await deps.clearReadDates(readId);
    } catch {
      clearFailed = true;
    }
  }
  if (clearFailed) return false;
  dirtyReads.delete(bookId);
  return true;
}

/**
 * Clear every dated read outside the approved history: the reads a status
 * write of ours just dated, never the dates the comparison already saw.
 * Returns false when a clear could not finish.
 */
export async function clearUnapprovedDates(
  ctx: ApplyItemContext,
  entry: HardcoverRebuildDestinationEntry | null,
): Promise<boolean> {
  const leftovers: number[] = [];
  for (const readId of unapprovedDates(entry, ctx.approvedDated)) {
    try {
      await ctx.deps.clearReadDates(readId);
    } catch {
      leftovers.push(readId);
    }
  }
  if (leftovers.length > 0) {
    ctx.dirtyReads.set(ctx.bookId, [...(ctx.dirtyReads.get(ctx.bookId) ?? []), ...leftovers]);
    return false;
  }
  return true;
}

/**
 * A write whose response was lost may still have dated a read. That date
 * is ours by construction, so it is recorded for the next run to clear
 * first; without a readback it stays unattributable and the retry refuses
 * to touch it.
 */
export async function attributeLostWriteDates(
  ctx: ApplyItemContext,
  entryId: number | null,
): Promise<void> {
  try {
    const rows = await ctx.deps.readDestination(ctx.bookId);
    const lost = unapprovedDates(confirmEntry(rows, entryId), ctx.approvedDated);
    if (lost.length > 0) {
      ctx.dirtyReads.set(ctx.bookId, [...(ctx.dirtyReads.get(ctx.bookId) ?? []), ...lost]);
    }
  } catch {
    // The retry's readback-dedupe reports the date instead of guessing.
  }
}

async function onWriteError(ctx: ApplyItemContext, error: unknown): Promise<void> {
  ctx.noteRetryDelay(error);
  if (isAuthLoss(error)) {
    ctx.stop(AUTH_NEEDS_ATTENTION);
    return;
  }
  try {
    await ctx.ensureCurrent();
  } catch (error) {
    ctx.stop(stopReason(error));
  }
}

/**
 * The entry half of one approval (exoshelf-8sfi.4): create the missing
 * entry and confirm it by readback, or accept the existing one. Returns
 * true when the remaining changes are already accounted for and must not
 * run.
 */
export async function applyEntryChange(ctx: ApplyItemContext): Promise<boolean> {
  const approved = ctx.item.statusProposal;
  if (!ctx.entryChange || approved === null) return false;
  const preEntry = ctx.preEntry;
  return preEntry === null
    ? createMissingEntry(ctx, approved.statusId)
    : confirmExistingEntry(ctx, preEntry);
}

async function createMissingEntry(ctx: ApplyItemContext, statusId: number): Promise<boolean> {
  const editionId = positiveId(ctx.item.editionId);
  const positionKnockOn = (reason: string) => {
    if (ctx.positionChange) ctx.results.set("position", "skipped", reason);
  };
  // A removal the reader has not approved back stays out (ADR 0026).
  if (
    !ctx.explicitApproval &&
    destinationRemoval(ctx.parsedCached, ctx.destinationAccountId) !== false
  ) {
    ctx.results.set("entry", "skipped", REMOVED_ON_PURPOSE);
    positionKnockOn(POSITION_NEEDS_ENTRY);
    return true;
  }
  let createdId: number;
  try {
    createdId = await ctx.deps.createEntry({ bookId: ctx.bookId, statusId, editionId });
  } catch (error) {
    ctx.results.set("entry", "failed", ENTRY_FAILED);
    positionKnockOn(POSITION_NEEDS_ENTRY);
    await attributeLostWriteDates(ctx, null);
    await onWriteError(ctx, error);
    return true;
  }
  ctx.resolvedEntryId = createdId;
  let post: HardcoverRebuildDestinationEntry[];
  try {
    post = await ctx.deps.readDestination(ctx.bookId);
  } catch {
    ctx.results.set("entry", "failed", UNCONFIRMED);
    positionKnockOn(LOOKUP_FAILED);
    await attributeLostWriteDates(ctx, createdId);
    return true;
  }
  const workingEntry = confirmEntry(post, createdId);
  if (workingEntry === null) {
    ctx.results.set("entry", "failed", UNCONFIRMED);
    positionKnockOn(LOOKUP_FAILED);
    return true;
  }
  ctx.workingEntry = workingEntry;
  if (await clearUnapprovedDates(ctx, workingEntry)) {
    ctx.results.set("entry", "completed", ENTRY_CREATED);
  } else {
    ctx.results.set("entry", "failed", DATE_CLEAR_FAILED);
  }
  return false;
}

async function confirmExistingEntry(
  ctx: ApplyItemContext,
  preEntry: HardcoverRebuildDestinationEntry,
): Promise<boolean> {
  const editionId = positiveId(ctx.item.editionId);
  const statusMatches =
    normalizedStatus(preEntry.status) === normalizedStatus(ctx.item.proposedStatus);
  const editionMatches = editionId === null || positiveId(preEntry.editionId) === editionId;
  if (!statusMatches || !editionMatches) {
    ctx.results.skipAll(UNCHANGED_SINCE);
    return true;
  }
  ctx.resolvedEntryId = positiveId(preEntry.id);
  // Dates ExoShelf cannot attribute to its own write are real history.
  if (unapprovedDates(preEntry, ctx.approvedDated).length > 0) {
    ctx.results.set("entry", "skipped", DATED_SINCE);
  } else {
    ctx.results.set("entry", "completed", ENTRY_ALREADY);
  }
  return false;
}

/**
 * The position half of one approval (exoshelf-8sfi.5): fill the one blank
 * position an undated read may carry. Never picks among sessions and never
 * writes a date.
 */
export async function applyPositionChange(ctx: ApplyItemContext): Promise<void> {
  const approved = ctx.item.positionProposal;
  if (!ctx.positionChange || approved === null) return;
  const finish = (outcome: HardcoverRebuildApplyOutcomeKind, reason: string) =>
    ctx.results.set("position", outcome, reason);
  const target = positionTarget(
    ctx.workingEntry,
    ctx.entryChange ? ctx.resolvedEntryId : approved.userBookId,
  );
  if ("skip" in target) {
    finish("skipped", target.skip);
    return;
  }
  const { entry, expectedId } = target;
  if (entry.reads.some((read) => read.progressPages === approved.page)) {
    finish("completed", POSITION_ALREADY);
    return;
  }
  const write = planWrite(
    planPosition(ctx.record, entry, ctx.proposedStatus),
    approved.page,
    expectedId,
    entry,
  );
  if ("skip" in write) {
    finish("skipped", write.skip);
    return;
  }
  await fillPosition(ctx, expectedId, approved.page, write.readId, finish);
}

/** The entry a position write must land on, unchanged since the comparison. */
function positionTarget(
  workingEntry: HardcoverRebuildDestinationEntry | null,
  expectedId: number | null,
): { entry: HardcoverRebuildDestinationEntry; expectedId: number } | { skip: string } {
  const targetId = positiveId(workingEntry?.id ?? null);
  if (
    workingEntry === null ||
    expectedId === null ||
    targetId === null ||
    targetId !== expectedId
  ) {
    return { skip: UNCHANGED_SINCE };
  }
  return { entry: workingEntry, expectedId };
}

/** The read a plan writes to, or why the plan no longer matches the approval. */
function planWrite(
  plan: PositionPlan | null,
  page: number,
  expectedId: number,
  entry: HardcoverRebuildDestinationEntry,
): { readId: number | null } | { skip: string } {
  if (plan === null || plan.action !== "offer") {
    return { skip: plan?.action === "skip" ? plan.reason : UNCHANGED_SINCE };
  }
  if (plan.page !== page || plan.userBookId !== expectedId) return { skip: UNCHANGED_SINCE };
  const existingReadId = plan.mode === "existing-read" ? positiveId(entry.reads[0]?.id) : null;
  if (plan.mode === "existing-read" && existingReadId === null) return { skip: UNCHANGED_SINCE };
  return { readId: existingReadId };
}

async function fillPosition(
  ctx: ApplyItemContext,
  expectedId: number,
  page: number,
  existingReadId: number | null,
  finish: (outcome: HardcoverRebuildApplyOutcomeKind, reason: string) => void,
): Promise<void> {
  try {
    const readId = existingReadId ?? (await ctx.deps.insertUndatedRead(expectedId));
    await ctx.deps.fillReadPosition(readId, page);
    finish("completed", POSITION_FILLED);
  } catch (error) {
    finish("failed", POSITION_FAILED);
    await onWriteError(ctx, error);
  }
}

/**
 * The status half of one approval (exoshelf-8sfi.4): restore the blank
 * status through the write-then-clear policy so no reading dates survive.
 */
export async function applyStatusChange(ctx: ApplyItemContext): Promise<void> {
  const approved = ctx.item.statusProposal;
  if (!ctx.statusChange || approved === null) return;
  const approvedId = approved.userBookId;
  const entryId = positiveId(ctx.preEntry?.id ?? null);
  const finish = (outcome: HardcoverRebuildApplyOutcomeKind, reason: string) =>
    ctx.results.set("status", outcome, reason);
  const preEntry = ctx.preEntry;
  if (preEntry === null || approvedId === null || entryId !== approvedId) {
    finish("skipped", UNCHANGED_SINCE);
    return;
  }
  const current = normalizedStatus(preEntry.status);
  const approvedStatus = normalizedStatus(ctx.item.proposedStatus);
  if (current !== null && current !== approvedStatus) {
    finish("skipped", UNCHANGED_SINCE);
    return;
  }
  if (current !== null) {
    // Dates ExoShelf cannot attribute to its own write are real history.
    if (unapprovedDates(preEntry, ctx.approvedDated).length > 0) {
      finish("skipped", DATED_SINCE);
    } else {
      finish("completed", STATUS_ALREADY);
    }
    return;
  }
  if (unapprovedDates(preEntry, ctx.approvedDated).length > 0) {
    // Someone dated reads meanwhile; their history stays untouched.
    finish("skipped", DATED_SINCE);
    return;
  }
  const written = await writeStatusConfirmed(ctx, approvedId, approved.statusId, entryId);
  finish(written.outcome, written.reason);
}

/** The write-then-clear tail: status write, readback confirm, then date clear. */
async function writeStatusConfirmed(
  ctx: ApplyItemContext,
  approvedId: number,
  statusId: number,
  entryId: number | null,
): Promise<{ outcome: HardcoverRebuildApplyOutcomeKind; reason: string }> {
  try {
    await ctx.deps.updateEntryStatus(approvedId, statusId);
  } catch (error) {
    await attributeLostWriteDates(ctx, entryId);
    await onWriteError(ctx, error);
    return { outcome: "failed", reason: STATUS_FAILED };
  }
  let post: HardcoverRebuildDestinationEntry[];
  try {
    post = await ctx.deps.readDestination(ctx.bookId);
  } catch {
    await attributeLostWriteDates(ctx, entryId);
    return { outcome: "failed", reason: UNCONFIRMED };
  }
  const postEntry = confirmEntry(post, entryId);
  if (postEntry === null) return { outcome: "failed", reason: UNCONFIRMED };
  if (await clearUnapprovedDates(ctx, postEntry)) {
    return { outcome: "completed", reason: STATUS_SET };
  }
  return { outcome: "failed", reason: DATE_CLEAR_FAILED };
}
