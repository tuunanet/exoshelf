import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildCancelResult,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildException,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
  HardcoverRebuildPreviewRequest,
  HardcoverRebuildDestinationEntry,
} from "../shared/hardcoverRebuild";
import { HARDCOVER_REBUILD_LIMITATIONS } from "../shared/hardcoverRebuild";
import type { HardcoverRebuildDestinationResult } from "./hardcoverRebuildBatch";
import {
  finishDestinationRead,
  planGroup,
  type GroupContribution,
} from "./hardcoverRebuildCompare";
import { bookExclusion, classifyEvidence, positiveId } from "./hardcoverRebuildProjection";
import { runApply } from "./hardcoverRebuildApply";
import { REBUILD_DESTINATION_BATCH_SIZE } from "./hardcoverConstants";

export interface HardcoverRebuildDeps {
  loadEvidence(): Promise<HardcoverRebuildEvidenceRecord[]>;
  verifyDestination(): Promise<{
    accountId: number;
    username: string | null;
    deviceAccountId: number | null;
  }>;
  verifiedAccountId(): number | null;
  identityEpoch(): number;
  destinationActive(accountId: number, deviceAccountId: number | null): Promise<boolean>;
  readDestination(bookId: number): Promise<HardcoverRebuildDestinationEntry[]>;
  readDestinations(
    bookIds: readonly number[],
  ): Promise<Map<number, HardcoverRebuildDestinationResult>>;
  createEntry(input: {
    bookId: number;
    statusId: number;
    editionId: number | null;
  }): Promise<number>;
  updateEntryStatus(userBookId: number, statusId: number): Promise<void>;
  clearReadDates(readId: number): Promise<void>;
  insertUndatedRead(userBookId: number): Promise<number>;
  fillReadPosition(readId: number, page: number): Promise<void>;
  newPreviewId(): string;
}

function emptyTotals() {
  return {
    addEntry: 0,
    fillBlankStatus: 0,
    preserved: 0,
    excluded: 0,
    exceptions: 0,
    positions: 0,
  };
}

export class HardcoverRebuildPlanner {
  private readonly previews = new Map<
    string,
    {
      preview: HardcoverRebuildPreview;
      generation: number;
      confirmedSourceAccountId: number | null;
      dirtyReads: Map<number, number[]>;
    }
  >();
  private readonly stalePreviewIds = new Set<string>();
  private generation = 0;

  constructor(private readonly deps: HardcoverRebuildDeps) {}

  cancel(previewId: string): HardcoverRebuildCancelResult {
    if (this.stalePreviewIds.delete(previewId)) return "stale";
    const stored = this.previews.get(previewId);
    if (stored === undefined) return "missing";
    this.previews.delete(previewId);
    const verified = this.deps.verifiedAccountId();
    return stored.generation === this.generation &&
      stored.preview.identityEpoch === this.deps.identityEpoch() &&
      (verified === null || verified === stored.preview.destination.accountId)
      ? "cancelled"
      : "stale";
  }

  invalidate(): void {
    this.generation += 1;
    for (const previewId of this.previews.keys()) this.stalePreviewIds.add(previewId);
    this.previews.clear();
  }

  handleEvent(name: string): void {
    if (name === "hardcover-settings-changed") this.invalidate();
  }

  async preview(request: HardcoverRebuildPreviewRequest): Promise<HardcoverRebuildPreview> {
    const generation = this.generation;
    const identityEpoch = this.deps.identityEpoch();
    const destination = await this.deps.verifyDestination();
    const verified = this.deps.verifiedAccountId();
    if (
      positiveId(destination.accountId) === null ||
      (verified !== null && verified !== destination.accountId) ||
      generation !== this.generation ||
      identityEpoch !== this.deps.identityEpoch()
    ) {
      throw new Error("Your Hardcover account changed. Compare again.");
    }
    const confirmedSourceAccountId = request.confirmedSourceAccountId ?? null;
    if (
      confirmedSourceAccountId !== null &&
      (positiveId(confirmedSourceAccountId) === null ||
        destination.deviceAccountId !== confirmedSourceAccountId)
    ) {
      throw new Error("The source account has changed on this device. Compare again.");
    }
    const records = await this.deps.loadEvidence();
    const ensureCurrent = async (): Promise<void> => {
      const destinationActive = await this.deps.destinationActive(
        destination.accountId,
        destination.deviceAccountId,
      );
      const verified = this.deps.verifiedAccountId();
      if (
        !destinationActive ||
        generation !== this.generation ||
        this.deps.identityEpoch() !== identityEpoch ||
        (verified !== null && verified !== destination.accountId)
      ) {
        throw new Error("Your Hardcover account changed. Compare again.");
      }
    };
    await ensureCurrent();
    const items: HardcoverRebuildItem[] = [];
    const exceptions: HardcoverRebuildException[] = [];

    const { groups, unusable, editionConflicts } = classifyEvidence(records);
    for (const { record, identity } of unusable) {
      const { bookId, mismatched, malformed } = identity;
      const message = malformed
        ? "The Hardcover link is invalid. Check the book match."
        : mismatched
          ? "The book and edition point to different Hardcover books. Check the match."
          : "Check that this book matches a book on Hardcover.";
      const exclusion = bookExclusion(
        bookId,
        [record],
        mismatched ? "ambiguous-evidence" : "invalid-evidence",
        message,
      );
      items.push(exclusion.item);
      exceptions.push(exclusion.exception);
    }

    const contributions: GroupContribution[] = [];
    for (const [bookId, group] of groups) {
      contributions.push(
        planGroup(
          bookId,
          group,
          editionConflicts,
          { accountId: destination.accountId, deviceAccountId: destination.deviceAccountId },
          confirmedSourceAccountId,
        ),
      );
    }
    const pendingReads = contributions.flatMap((contribution) =>
      contribution.pending === null ? [] : [contribution.pending],
    );
    const outcomes = new Map<number, HardcoverRebuildDestinationResult>();
    for (let start = 0; start < pendingReads.length; start += REBUILD_DESTINATION_BATCH_SIZE) {
      const chunk = pendingReads.slice(start, start + REBUILD_DESTINATION_BATCH_SIZE);
      await ensureCurrent();
      try {
        const batched = await this.deps.readDestinations(chunk.map((p) => p.bookId));
        for (const [bookId, result] of batched) outcomes.set(bookId, result);
      } catch (error) {
        for (const pending of chunk) outcomes.set(pending.bookId, { ok: false, error });
      }
    }
    for (const contribution of contributions) {
      items.push(...contribution.items);
      exceptions.push(...contribution.exceptions);
      if (contribution.pending !== null) {
        const finished = finishDestinationRead(
          contribution.pending,
          outcomes.get(contribution.pending.bookId),
        );
        items.push(...finished.items);
        exceptions.push(...finished.exceptions);
      }
    }

    await ensureCurrent();
    const totals = emptyTotals();
    for (const item of items) {
      if (item.action === "add-entry") totals.addEntry += 1;
      if (item.action === "fill-blank-status") totals.fillBlankStatus += 1;
      if (item.action === "preserve") totals.preserved += 1;
      if (item.action === "exclude") totals.excluded += 1;
      if (item.positionProposal !== null) totals.positions += 1;
    }
    totals.exceptions = exceptions.length;
    const preview: HardcoverRebuildPreview = {
      previewId: this.deps.newPreviewId(),
      destination: { accountId: destination.accountId, username: destination.username },
      identityEpoch,
      items,
      exceptions,
      totals,
      limitations: [...HARDCOVER_REBUILD_LIMITATIONS],
    };
    this.previews.set(preview.previewId, {
      preview,
      generation,
      confirmedSourceAccountId,
      dirtyReads: new Map(),
    });
    return preview;
  }

  /**
   * Apply the changes one comparison summarized (exoshelf-8sfi.4/.5): the
   * missing entries, the blank statuses and the position gaps. The renderer
   * approves the summary only: identity, destination and every change are
   * rechecked in main before the first write and between writes.
   */
  async apply(previewId: string): Promise<HardcoverRebuildApplyResult> {
    const stored = this.previews.get(previewId);
    if (stored === undefined) throw new Error("Compare again before applying.");
    const generation = this.generation;
    const identityEpoch = this.deps.identityEpoch();
    const destination = await this.deps.verifyDestination();
    const verified = this.deps.verifiedAccountId();
    if (
      positiveId(destination.accountId) === null ||
      (verified !== null && verified !== destination.accountId) ||
      generation !== this.generation ||
      identityEpoch !== this.deps.identityEpoch() ||
      stored.generation !== generation ||
      stored.preview.identityEpoch !== identityEpoch
    ) {
      throw new Error("Your Hardcover account changed. Compare again.");
    }
    const ensureCurrent = async (): Promise<void> => {
      const destinationActive = await this.deps.destinationActive(
        destination.accountId,
        destination.deviceAccountId,
      );
      const verified = this.deps.verifiedAccountId();
      if (
        !destinationActive ||
        generation !== this.generation ||
        this.deps.identityEpoch() !== identityEpoch ||
        (verified !== null && verified !== destination.accountId)
      ) {
        throw new Error("Your Hardcover account changed. Compare again.");
      }
    };
    await ensureCurrent();
    return runApply({
      preview: stored.preview,
      confirmedSourceAccountId: stored.confirmedSourceAccountId,
      destination,
      ensureCurrent,
      dirtyReads: stored.dirtyReads,
      deps: this.deps,
    });
  }
}
