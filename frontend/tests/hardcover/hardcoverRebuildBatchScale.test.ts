import { describe, expect, it } from "vitest";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import { HardcoverRebuildBatchReader } from "../../../electron/main/hardcoverRebuildBatch";
import { REBUILD_DESTINATION_BATCH_SIZE } from "../../../electron/main/hardcoverConstants";
import { NOW, evidence, harness } from "./rebuildFixtures";

const SCALE_BOOKS = 1025;

function scaledEvidence() {
  return Array.from({ length: SCALE_BOOKS }, (_, index) => {
    const remoteId = 10_000 + index;
    return evidence({
      bookUid: `book-${index}`,
      bookId: index + 1,
      title: `Scale book ${index}`,
      link: { ...evidence().link, bookUid: `book-${index}`, remoteId: String(remoteId) },
      match: {
        editionId: 11,
        facts: JSON.stringify({ hardcoverBookId: remoteId }),
        updatedAt: NOW,
      },
      cachedEntries: [],
    });
  });
}

describe("batched destination reads at scale", () => {
  it("reads 1000+ books with bounded requests and complete results", async () => {
    const { deps } = harness(scaledEvidence());
    const requests: Array<{ aliases: number; books: number[] }> = [];
    const batchReader = new HardcoverRebuildBatchReader({
      graphqlPartial: async (query, variables) => {
        const books = Object.values(variables ?? {}).map(Number);
        requests.push({
          aliases: query.match(/user_books\(where:/g)?.length ?? 0,
          books,
        });
        return {
          data: {
            me: [Object.fromEntries(Object.keys(variables ?? {}).map((alias) => [alias, []]))],
          },
        } as never;
      },
    });
    deps.readDestinations = (bookIds) => batchReader.readDestinations(bookIds);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(requests).toHaveLength(Math.ceil(SCALE_BOOKS / REBUILD_DESTINATION_BATCH_SIZE));
    for (const request of requests) {
      expect(request.aliases).toBeLessThanOrEqual(REBUILD_DESTINATION_BATCH_SIZE);
      expect(request.aliases).toBe(request.books.length);
    }
    const requested = new Set(requests.flatMap((request) => request.books));
    expect(requested.size).toBe(SCALE_BOOKS);
    expect(preview.items).toHaveLength(SCALE_BOOKS);
    expect(preview.totals).toMatchObject({ addEntry: SCALE_BOOKS, exceptions: 0 });
  });

  it("re-checks one book in one aliased request at 1000+ book scale", async () => {
    const { deps } = harness(scaledEvidence());
    const requests: number[][] = [];
    const batchReader = new HardcoverRebuildBatchReader({
      graphqlPartial: async (_query, variables) => {
        requests.push(Object.values(variables ?? {}).map(Number));
        return {
          data: {
            me: [Object.fromEntries(Object.keys(variables ?? {}).map((alias) => [alias, []]))],
          },
        } as never;
      },
    });
    deps.readDestinations = (bookIds) => batchReader.readDestinations(bookIds);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({}, { onlyBooks: new Set([10_042]) });

    expect(requests).toEqual([[10_042]]);
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({ hardcoverBookId: 10_042, action: "add-entry" });
  });
});
