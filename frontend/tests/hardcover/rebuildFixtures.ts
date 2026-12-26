import { vi } from "vitest";

import type { HardcoverRebuildDeps } from "../../../electron/main/hardcoverRebuild";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
} from "../../../electron/shared/hardcoverRebuild";

export const NOW = "2026-12-24T00:00:00.000Z";

export function evidence(overrides: Record<string, unknown> = {}) {
  const link = overrides.link as { remoteId?: unknown } | null | undefined;
  const remoteId = Number(link?.remoteId ?? 101);
  const hardcoverBookId = Number.isSafeInteger(remoteId) && remoteId > 0 ? remoteId : 101;
  return {
    bookUid: "book-1",
    bookId: 1,
    title: "Mixed evidence",
    progressPercent: 60,
    progressUpdatedAt: NOW,
    link: {
      bookUid: "book-1",
      provider: "hardcover",
      remoteId: "101",
      status: "dropped",
      statusUpdatedAt: NOW,
      linkedAt: NOW,
      updatedAt: NOW,
    },
    match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 101 }), updatedAt: NOW },
    cachedEntries: [
      {
        accountId: 101,
        userBook: JSON.stringify({
          hardcoverBookId,
          status: "Did Not Finish",
          userBookId: 9001,
        }),
        updatedAt: NOW,
      },
    ],
    pendingProgress: null,
    editionLinkBookUids: [],
    ...overrides,
  };
}

export function harness(records: readonly unknown[]) {
  const readDestination = vi.fn(
    async (_bookId: number): Promise<HardcoverRebuildDestinationEntry[]> => [],
  );
  const deps: HardcoverRebuildDeps = {
    loadEvidence: vi.fn(async () => records as HardcoverRebuildEvidenceRecord[]),
    verifyDestination: vi.fn(async () => ({
      accountId: 202,
      username: "Elsewhere",
      deviceAccountId: 101,
    })),
    verifiedAccountId: () => 202,
    identityEpoch: () => 7,
    destinationActive: vi.fn(async () => true),
    readDestination,
    insertUndatedRead: vi.fn(async (userBookId: number) => userBookId),
    fillReadPosition: vi.fn(async () => undefined),
    newPreviewId: () => "preview-1",
  };
  return { deps, readDestination };
}
