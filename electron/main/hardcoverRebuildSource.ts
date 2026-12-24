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
      ? `Cached entry from account #${entry.accountId} belongs to a different Hardcover book (#${entry.hardcoverBookId}) and was not used.`
      : null;
  }
  return entry.reason === "malformed"
    ? `Cached entry from account #${entry.accountId} is unreadable and was not used.`
    : `Cached entry from account #${entry.accountId} cannot prove its remote book identity and was not used.`;
}
