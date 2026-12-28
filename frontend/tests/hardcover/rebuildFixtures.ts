import { vi } from "vitest";

import type { HardcoverRebuildDeps } from "../../../electron/main/hardcoverRebuildDeps";
import type { HardcoverRebuildDestinationResult } from "../../../electron/main/hardcoverRebuildBatch";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildDestinationRead,
  HardcoverRebuildEvidenceRecord,
} from "../../../electron/shared/hardcoverRebuild";

export const NOW = "2026-12-24T00:00:00.000Z";

export const STATUS_LABEL_BY_ID: Record<number, string> = {
  1: "Want to Read",
  2: "Currently Reading",
  3: "Read",
  4: "Paused",
  5: "Did Not Finish",
};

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
    // Batched reads adapt to the per-book mock so tests keep driving reads
    // one book at a time; `this` picks up any per-book override.
    async readDestinations(bookIds) {
      const outcomes = new Map<number, HardcoverRebuildDestinationResult>();
      for (const bookId of bookIds) {
        try {
          outcomes.set(bookId, { ok: true, entries: await this.readDestination(bookId) });
        } catch (error) {
          outcomes.set(bookId, { ok: false, error });
        }
      }
      return outcomes;
    },
    createEntry: vi.fn(async () => 5201),
    updateEntryStatus: vi.fn(async () => undefined),
    clearReadDates: vi.fn(async () => undefined),
    insertUndatedRead: vi.fn(async (userBookId: number) => userBookId),
    fillReadPosition: vi.fn(async () => undefined),
    newPreviewId: () => "preview-1",
  };
  return { deps, readDestination };
}

export function fakeRead(
  id: number,
  overrides: Partial<HardcoverRebuildDestinationRead> = {},
): HardcoverRebuildDestinationRead {
  return {
    id,
    progress: null,
    progressPages: null,
    editionId: null,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

/**
 * A stateful remote fake for apply tests: every write mutates the map the
 * readback serves, and status writes behave like the live server — a new
 * dated read appears behind every status write and is never adopted from
 * existing reads (the 2026-12-26 probe).
 */
export function applyHarness(
  records: readonly unknown[],
  remote: Map<number, HardcoverRebuildDestinationEntry[]>,
) {
  const base = harness(records);
  let nextReadId = 7100;
  let nextEntryId = 5200;
  const findEntry = (userBookId: number) => {
    for (const entries of remote.values()) {
      const entry = entries.find((candidate) => candidate.id === userBookId);
      if (entry !== undefined) return entry;
    }
    return undefined;
  };
  const createEntry = vi.fn(
    async (input: { bookId: number; statusId: number; editionId: number | null }) => {
      const id = nextEntryId++;
      const entry: HardcoverRebuildDestinationEntry = {
        bookId: input.bookId,
        id,
        status: STATUS_LABEL_BY_ID[input.statusId] ?? null,
        rating: null,
        editionId: input.editionId,
        reads: [],
      };
      const entries = remote.get(input.bookId) ?? [];
      entries.push(entry);
      remote.set(input.bookId, entries);
      return id;
    },
  );
  const updateEntryStatus = vi.fn(async (userBookId: number, statusId: number) => {
    const entry = findEntry(userBookId);
    if (entry === undefined) throw new Error("user book not found");
    entry.status = STATUS_LABEL_BY_ID[statusId] ?? null;
    const finished = statusId === 3;
    entry.reads.push(
      fakeRead(nextReadId++, {
        progressPages: finished ? 400 : null,
        startedAt: finished ? null : "2026-12-27",
        finishedAt: finished ? "2026-12-27" : null,
      }),
    );
  });
  const clearReadDates = vi.fn(async (readId: number) => {
    for (const entries of remote.values()) {
      for (const entry of entries) {
        const read = entry.reads.find((candidate) => candidate.id === readId);
        if (read !== undefined) {
          read.startedAt = null;
          read.finishedAt = null;
          return;
        }
      }
    }
    throw new Error("read not found");
  });
  const insertUndatedRead = vi.fn(async (userBookId: number) => {
    const entry = findEntry(userBookId);
    if (entry === undefined) throw new Error("user book not found");
    const readId = nextReadId++;
    entry.reads.push(fakeRead(readId));
    return readId;
  });
  const fillReadPosition = vi.fn(async (readId: number, page: number) => {
    for (const entries of remote.values()) {
      for (const entry of entries) {
        const read = entry.reads.find((candidate) => candidate.id === readId);
        if (read !== undefined) {
          read.progressPages = page;
          return;
        }
      }
    }
    throw new Error("read not found");
  });
  const deps = {
    ...base.deps,
    readDestination: vi.fn(async (bookId: number) => {
      const rows = remote.get(bookId);
      if (rows === undefined) throw new Error("fixture lookup failed");
      return rows;
    }),
    createEntry,
    updateEntryStatus,
    clearReadDates,
    insertUndatedRead,
    fillReadPosition,
  };
  return {
    deps,
    createEntry,
    updateEntryStatus,
    clearReadDates,
    insertUndatedRead,
    fillReadPosition,
  };
}
