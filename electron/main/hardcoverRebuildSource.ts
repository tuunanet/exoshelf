import type { HardcoverRebuildStatus } from "../shared/hardcoverRebuild";
import {
  HARDCOVER_STATUS_LABELS,
  normalizeHardcoverStatus,
  progressStatusLabel,
} from "../shared/hardcoverStatus";
import type { ParsedCachedEntry } from "./hardcoverRebuildProjection";

export interface CachedStatus {
  accountId: number;
  label: string;
  status: HardcoverRebuildStatus | null;
}

export function localStatus(percent: number | null): HardcoverRebuildStatus | null {
  if (percent === null || percent <= 0 || percent > 100) return null;
  return progressStatusLabel(percent === 100);
}

/** The status one comparison suggests: local progress first, then a confirmed copy. */
export function proposedStatusFor(
  percent: number | null,
  parsedCached: ParsedCachedEntry[],
  destinationAccountId: number,
  deviceAccountId: number | null,
  confirmedSourceAccountId: number | null,
): HardcoverRebuildStatus | null {
  const localProposal = localStatus(percent);
  if (localProposal !== null) return localProposal;
  if (confirmedSourceAccountId === null) return null;
  const cached = cachedStatuses(
    parsedCached,
    destinationAccountId,
    destinationAccountId === deviceAccountId,
  );
  return cached.find((entry) => entry.accountId === confirmedSourceAccountId)?.status ?? null;
}

export function cachedStatuses(
  entries: ParsedCachedEntry[],
  destinationAccountId: number,
  includeDestinationAccount: boolean,
): CachedStatus[] {
  const statuses: CachedStatus[] = [];
  for (const cached of entries) {
    if (cached.kind !== "match" || cached.status === null) continue;
    if (cached.accountId === destinationAccountId && !includeDestinationAccount) continue;
    const normalized = normalizeHardcoverStatus(cached.status);
    statuses.push({
      accountId: cached.accountId,
      label: cached.status,
      status: normalized === null ? null : HARDCOVER_STATUS_LABELS[normalized],
    });
  }
  return statuses;
}

export function cachedIdentityMessage(entry: ParsedCachedEntry): string | null {
  if (entry.kind === "match" || entry.kind === "different") {
    return entry.kind === "different"
      ? `The copy saved from account #${entry.accountId} belongs to a different Hardcover book (#${entry.hardcoverBookId}).`
      : null;
  }
  return entry.reason === "malformed"
    ? `ExoShelf couldn’t read the copy saved from account #${entry.accountId}.`
    : `ExoShelf couldn’t tell which book this belongs to in account #${entry.accountId}.`;
}
