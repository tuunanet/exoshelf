import type { HardcoverRebuildStatus } from "../shared/hardcoverRebuild";
import {
  DROPPED_LABEL,
  PAUSED_LABEL,
  READ_LABEL,
  READING_LABEL,
  WANT_TO_READ_LABEL,
} from "./hardcoverConstants";
import type { ParsedCachedEntry } from "./hardcoverRebuildProjection";

export interface CachedStatus {
  accountId: number;
  label: string;
  status: HardcoverRebuildStatus | null;
}

const REBUILD_STATUS_BY_LABEL: Record<string, HardcoverRebuildStatus> = {
  "want to read": WANT_TO_READ_LABEL,
  want_to_read: WANT_TO_READ_LABEL,
  "currently reading": READING_LABEL,
  reading: READING_LABEL,
  read: READ_LABEL,
  finished: READ_LABEL,
  paused: PAUSED_LABEL,
  dnf: DROPPED_LABEL,
  dropped: DROPPED_LABEL,
  "did not finish": DROPPED_LABEL,
};

function normalizeStatus(label: string): HardcoverRebuildStatus | null {
  return REBUILD_STATUS_BY_LABEL[label.trim().toLowerCase()] ?? null;
}

export function localStatus(percent: number | null): HardcoverRebuildStatus | null {
  if (percent === null || percent <= 0 || percent > 100) return null;
  return percent === 100 ? READ_LABEL : READING_LABEL;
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
    statuses.push({
      accountId: cached.accountId,
      label: cached.status,
      status: normalizeStatus(cached.status),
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
