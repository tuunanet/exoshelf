import { describe, expect, it, vi } from "vitest";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type { HardcoverRebuildDestinationResult } from "../../../electron/main/hardcoverRebuildBatch";
import { NOW, evidence, harness } from "./rebuildFixtures";

function linked(bookUid: string, remoteId: number, overrides: Record<string, unknown> = {}) {
  return evidence({
    bookUid,
    link: { ...evidence().link, remoteId: String(remoteId) },
    match: {
      editionId: 11,
      facts: JSON.stringify({ hardcoverBookId: remoteId }),
      updatedAt: NOW,
    },
    cachedEntries: [],
    ...overrides,
  });
}

function batch(
  outcomes: Map<number, HardcoverRebuildDestinationResult>,
): (bookIds: readonly number[]) => Promise<Map<number, HardcoverRebuildDestinationResult>> {
  return async (bookIds) =>
    new Map(bookIds.map((bookId) => [bookId, outcomes.get(bookId)]) as never);
}

describe("HardcoverRebuildPlanner batched destination reads", () => {
  it("reads destinations in one batched call for exactly the books that need one", async () => {
    const records = [
      linked("one", 501),
      linked("two", 502),
      evidence({
        bookUid: "match-only",
        progressPercent: null,
        progressUpdatedAt: null,
        link: null,
        match: {
          editionId: 22,
          facts: JSON.stringify({ hardcoverBookId: 503 }),
          updatedAt: NOW,
        },
        cachedEntries: [],
      }),
    ];
    const { deps, readDestination } = harness(records);
    const readDestinations = vi.fn(batch(new Map()));
    deps.readDestinations = readDestinations;
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(readDestinations).toHaveBeenCalledTimes(1);
    expect(readDestinations).toHaveBeenCalledWith([501, 502]);
    expect(readDestination).not.toHaveBeenCalled();
    expect(preview.items).toHaveLength(3);
  });

  it("keeps failed and missing batched lookups from implying absence", async () => {
    const records = [linked("one", 501), linked("two", 502)];
    const { deps } = harness(records);
    deps.readDestinations = batch(
      new Map([[501, { ok: false, error: new Error("fixture unavailable") }]]),
    );
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items.map((item) => item.action)).toEqual(["exclude", "exclude"]);
    for (const item of preview.items) {
      expect(item.destination).toBe("lookup-failed");
      expect(item.exclusionReason).toBe("Hardcover didn’t return a result we could use.");
    }
    expect(preview.exceptions).toEqual([
      expect.objectContaining({ kind: "lookup-failed", hardcoverBookId: 501 }),
      expect.objectContaining({ kind: "lookup-failed", hardcoverBookId: 502 }),
    ]);
    expect(preview.totals.addEntry).toBe(0);
  });

  it("finishes each book with the per-book result shape", async () => {
    const records = [linked("empty", 601), linked("one-entry", 602), linked("two-entries", 603)];
    const { deps } = harness(records);
    deps.readDestinations = batch(
      new Map([
        [601, { ok: true, entries: [] }],
        [
          602,
          {
            ok: true,
            entries: [
              { bookId: 602, id: 5002, status: null, rating: null, editionId: null, reads: [] },
            ],
          },
        ],
        [
          603,
          {
            ok: true,
            entries: [
              { bookId: 603, id: 5003, status: null, rating: null, editionId: null, reads: [] },
              { bookId: 603, id: 5004, status: "Read", rating: null, editionId: null, reads: [] },
            ],
          },
        ],
      ]),
    );
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items.map((item) => item.action)).toEqual([
      "add-entry",
      "fill-blank-status",
      "exclude",
    ]);
    expect(preview.items.map((item) => item.destination)).toEqual([
      "missing",
      "existing",
      "existing",
    ]);
    expect(preview.exceptions).toEqual([
      expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 603 }),
    ]);
  });

  it("keeps item order when a finished book comes before a batched one", async () => {
    const records = [
      evidence({
        bookUid: "no-progress",
        progressPercent: null,
        progressUpdatedAt: null,
        link: null,
        match: {
          editionId: 11,
          facts: JSON.stringify({ hardcoverBookId: 701 }),
          updatedAt: NOW,
        },
        cachedEntries: [],
      }),
      linked("pending", 702),
    ];
    const { deps } = harness(records);
    deps.readDestinations = batch(new Map([[702, { ok: true, entries: [] }]]));
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items.map((item) => item.action)).toEqual(["exclude", "add-entry"]);
    expect(preview.items[1]).toMatchObject({ hardcoverBookId: 702, destination: "missing" });
  });
});
