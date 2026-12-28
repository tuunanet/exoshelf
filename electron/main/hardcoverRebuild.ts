import {
  HARDCOVER_REBUILD_LIMITATIONS,
  type HardcoverRebuildApplyResult,
  type HardcoverRebuildCancelResult,
  type HardcoverRebuildEvidenceRecord,
  type HardcoverRebuildException,
  type HardcoverRebuildItem,
  type HardcoverRebuildPreview,
  type HardcoverRebuildPreviewRequest,
  type HardcoverRebuildDestinationEntry,
} from "../shared/hardcoverRebuild";
import {
  cachedIdentityMessage,
  cachedStatuses,
  localStatus,
  proposedStatusFor,
} from "./hardcoverRebuildSource";
import {
  bookExclusion,
  classifyEvidence,
  destinationDetails,
  destinationRemoval,
  excludedItem,
  parseCachedEntry,
  planPosition,
  positionFields,
  positiveId,
  statusProposalFor,
} from "./hardcoverRebuildProjection";
import { runApply } from "./hardcoverRebuildApply";

/**
 * One apply run's runner-side options: recovery runs carry their durable
 * write-then-clear debt, retry passes address only failed books, and the
 * engine adds its own stop condition (revoke) to every guard.
 */
export interface HardcoverRebuildApplyRunOptions {
  dirtyReads?: Map<number, number[]>;
  onlyBooks?: ReadonlySet<number>;
  guard?(): Promise<void>;
}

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
  private applyQueue: Promise<unknown> = Promise.resolve();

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

    for (const [bookId, group] of groups) {
      const bookUids = group.map((record) => record.bookUid);
      const titles = group.map((record) => record.title);
      if (group.length > 1) {
        const message =
          "Several books on this device match the same Hardcover book. Check their matches.";
        const exclusion = bookExclusion(bookId, group, "ambiguous-evidence", message);
        items.push(exclusion.item);
        exceptions.push(exclusion.exception);
        continue;
      }
      const record = group[0];
      if (record === undefined) continue;
      if (editionConflicts.has(record.bookUid)) {
        const message = "Check the linked editions. They match different Hardcover books.";
        const exclusion = bookExclusion(bookId, group, "ambiguous-evidence", message);
        items.push(exclusion.item);
        exceptions.push(exclusion.exception);
        continue;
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
        continue;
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
      const linkStatusMessage = "ExoShelf can’t tell which account saved this status.";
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
          message: linkStatusMessage,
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
            ? linkStatusMessage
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
        continue;
      }

      await ensureCurrent();
      let entries: HardcoverRebuildDestinationEntry[];
      try {
        entries = await this.deps.readDestination(bookId);
      } catch {
        exceptions.push({
          kind: "lookup-failed",
          hardcoverBookId: bookId,
          bookUids,
          titles,
          message: "Couldn’t check this book on Hardcover. Try comparing again later.",
          sourceAccountId: null,
        });
        items.push({
          ...base,
          destination: "lookup-failed",
          exclusionReason: "Hardcover didn’t return a result we could use.",
        });
        continue;
      }
      await ensureCurrent();
      if (entries.length === 0) {
        const removed = destinationRemoval(parsedCached, destination.accountId);
        if (removed !== false) {
          const malformed = removed === null;
          const destinationCache = parsedCached.find(
            (entry) => entry.accountId === destination.accountId,
          );
          const identityMessage = destinationCache ? cachedIdentityMessage(destinationCache) : null;
          const message = malformed
            ? (identityMessage ?? "ExoShelf couldn’t check whether you removed this book.")
            : "You may have removed this book from Hardcover on purpose.";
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
      } else if (entries.length > 1) {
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
      } else {
        const entry = entries[0];
        if (entry === undefined) throw new Error("Hardcover destination entry was missing.");
        items.push({
          ...base,
          ...destinationDetails(entry, proposedStatus),
          destination: "existing",
          exclusionReason: null,
          ...positionFields(planPosition(record, entry, proposedStatus)),
        });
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
   * rechecked in main before the first write and between writes. Runs
   * serialize, so a recovery run and a manual approval can never interleave
   * their recheck-then-write steps.
   */
  async apply(
    previewId: string,
    options?: HardcoverRebuildApplyRunOptions,
  ): Promise<HardcoverRebuildApplyResult> {
    const run = this.applyQueue.then(() => this.applyNow(previewId, options));
    this.applyQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async applyNow(
    previewId: string,
    options?: HardcoverRebuildApplyRunOptions,
  ): Promise<HardcoverRebuildApplyResult> {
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
      dirtyReads: options?.dirtyReads ?? stored.dirtyReads,
      ...(options?.onlyBooks === undefined ? {} : { onlyBooks: options.onlyBooks }),
      ...(options?.guard === undefined ? {} : { guard: options.guard }),
      deps: this.deps,
    });
  }
}
