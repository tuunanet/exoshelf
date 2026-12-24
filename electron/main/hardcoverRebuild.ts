import {
  HARDCOVER_REBUILD_LIMITATIONS,
  type HardcoverRebuildCancelResult,
  type HardcoverRebuildEvidenceRecord,
  type HardcoverRebuildException,
  type HardcoverRebuildItem,
  type HardcoverRebuildPreview,
  type HardcoverRebuildPreviewRequest,
  type HardcoverRebuildDestinationEntry,
} from "../shared/hardcoverRebuild";
import { cachedIdentityMessage, cachedStatuses, localStatus } from "./hardcoverRebuildSource";
import {
  bookExclusion,
  destinationDetails,
  destinationRemoval,
  excludedItem,
  parseCachedEntry,
  positiveId,
} from "./hardcoverRebuildProjection";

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
  newPreviewId(): string;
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

interface BookIdentity {
  bookId: number | null;
  mismatched: boolean;
  malformed: boolean;
}

function classifyBookIdentity(record: HardcoverRebuildEvidenceRecord): BookIdentity {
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyTotals() {
  return { addEntry: 0, fillBlankStatus: 0, preserved: 0, excluded: 0, exceptions: 0 };
}

export class HardcoverRebuildPlanner {
  private readonly previews = new Map<
    string,
    { preview: HardcoverRebuildPreview; generation: number }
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
      throw new Error("The Hardcover account changed while the preview was being created.");
    }
    const confirmedSourceAccountId = request.confirmedSourceAccountId ?? null;
    if (
      confirmedSourceAccountId !== null &&
      (positiveId(confirmedSourceAccountId) === null ||
        destination.deviceAccountId !== confirmedSourceAccountId)
    ) {
      throw new Error(
        "The confirmed source does not match this device's Hardcover account binding.",
      );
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
        throw new Error("The Hardcover account changed while the preview was being created.");
      }
    };
    await ensureCurrent();
    const items: HardcoverRebuildItem[] = [];
    const exceptions: HardcoverRebuildException[] = [];

    const groups = new Map<number, HardcoverRebuildEvidenceRecord[]>();
    const identities = new Map<string, BookIdentity>();
    for (const record of records) {
      const identity = classifyBookIdentity(record);
      identities.set(record.bookUid, identity);
      const { bookId, mismatched, malformed } = identity;
      if (mismatched || malformed || bookId === null) {
        const message = malformed
          ? "The provider link or edition match has a malformed Hardcover book id."
          : mismatched
            ? "The provider link and edition match name different Hardcover books."
            : "The provider link and edition match do not identify one valid Hardcover book.";
        const exclusion = bookExclusion(
          bookId,
          [record],
          mismatched ? "ambiguous-evidence" : "invalid-evidence",
          message,
        );
        items.push(exclusion.item);
        exceptions.push(exclusion.exception);
        continue;
      }
      const group = groups.get(bookId) ?? [];
      group.push(record);
      groups.set(bookId, group);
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

    for (const [bookId, group] of groups) {
      const bookUids = group.map((record) => record.bookUid);
      const titles = group.map((record) => record.title);
      if (group.length > 1) {
        const message =
          "Multiple local books name the same Hardcover book; no evidence was merged.";
        const exclusion = bookExclusion(bookId, group, "ambiguous-evidence", message);
        items.push(exclusion.item);
        exceptions.push(exclusion.exception);
        continue;
      }
      const record = group[0];
      if (record === undefined) continue;
      if (editionConflicts.has(record.bookUid)) {
        const linkedUids = record.editionLinkBookUids.filter((uid) => editionConflicts.has(uid));
        const message = `Edition-linked evidence for ${[record.bookUid, ...linkedUids].join(", ")} names different Hardcover books; no evidence was merged.`;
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
          message: `Pending local progress ${record.pendingProgress.progressPercent}% was not used or acknowledged.`,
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
        const message = `Local progress ${percent}% is outside the supported 0–100 range.`;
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
      const proposedStatus = localProposal ?? confirmedCached?.status ?? null;
      const evidence = [
        ...(percent === null ? [] : [`Local progress ${percent}%`]),
        ...cached.map((entry) => `Cached status ${entry.label} from account #${entry.accountId}`),
      ];
      const cachedOnly = cached.length > 0 || record.link?.status != null;
      const cachedAccountIds = [...new Set(cached.map((entry) => entry.accountId))];
      const linkStatusOnly = cachedAccountIds.length === 0 && record.link?.status != null;
      const linkStatusMessage = "Provider link status has no account provenance and was not used.";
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
          message:
            "Cached statuses from multiple accounts conflict; confirm one source for this preview.",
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
            ? `Confirmed source account #${confirmedSourceAccountId} has no cached status for this book.`
            : `Confirmed source account #${confirmedSourceAccountId} has no supported cached status.`;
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
              ? `Cached status from account #${accountId} cannot be confirmed on this device.`
              : "Cached status alone needs confirmation of the source account before it can be used.",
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
              ? "The confirmed source has no usable cached status."
              : cachedOnly
                ? "Cached status needs source confirmation; match and zero progress supply no intent."
                : "Match-only and zero-progress records supply no reading intent.",
      };
      if (proposedStatus === null) {
        items.push(base);
        continue;
      }

      await ensureCurrent();
      let entries: HardcoverRebuildDestinationEntry[];
      try {
        entries = await this.deps.readDestination(bookId);
      } catch (error) {
        exceptions.push({
          kind: "lookup-failed",
          hardcoverBookId: bookId,
          bookUids,
          titles,
          message: `Destination lookup failed: ${messageOf(error)}`,
          sourceAccountId: null,
        });
        items.push({
          ...base,
          destination: "lookup-failed",
          exclusionReason: "The destination could not be read.",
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
            ? (identityMessage ??
              "The destination account cache is unreadable; absence was not used to propose an insert.")
            : "A remembered destination entry or removal marker means this absence may be deliberate.";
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
          ...destinationDetails(entry),
          destination: "existing",
          exclusionReason: null,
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
    this.previews.set(preview.previewId, { preview, generation });
    return preview;
  }
}
