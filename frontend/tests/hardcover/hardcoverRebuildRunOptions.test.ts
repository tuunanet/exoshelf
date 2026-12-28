import { describe, expect, it, vi } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
} from "../../../electron/shared/hardcoverRebuild";
import type { HardcoverRecoveryRunItem } from "../../../electron/shared/hardcoverRecoveryRun";
import { NOW, applyHarness, evidence, fakeRead } from "./rebuildFixtures";

function factsFor(remoteId: number) {
  return JSON.stringify({
    hardcoverBookId: remoteId,
    edition: { id: 11, format: "Hardcover", pages: 400 },
    editions: [{ id: 11, format: "Hardcover", pages: 400 }],
  });
}

function record(overrides: Record<string, unknown> = {}): HardcoverRebuildEvidenceRecord {
  return evidence({
    link: { ...evidence().link, status: null },
    match: { editionId: 11, facts: factsFor(101), updatedAt: NOW },
    cachedEntries: [],
    ...overrides,
  }) as unknown as HardcoverRebuildEvidenceRecord;
}

function recordFor(
  remoteId: number,
  overrides: Record<string, unknown> = {},
): HardcoverRebuildEvidenceRecord {
  return record({
    link: { ...evidence().link, remoteId: String(remoteId), status: null },
    match: { editionId: 11, facts: factsFor(remoteId), updatedAt: NOW },
    ...overrides,
  });
}

function entry(
  hardcoverBookId: number,
  userBookId: number,
  reads: HardcoverRebuildDestinationEntry["reads"],
): HardcoverRebuildDestinationEntry {
  return {
    bookId: hardcoverBookId,
    id: userBookId,
    status: "Currently Reading",
    rating: null,
    editionId: 11,
    reads,
  };
}

/** The cached trace of an entry the account once had: a removal suspect. */
function removedFrom(accountId: number, hardcoverBookId: number) {
  return {
    accountId,
    userBook: JSON.stringify({
      hardcoverBookId,
      status: "Currently Reading",
      userBookId: 9001,
    }),
    updatedAt: NOW,
  };
}

describe("HardcoverRebuildPlanner run options", () => {
  it("carries the stop reason so a stopped run never reads as finished", async () => {
    const records = [
      record({ bookUid: "first", bookId: 1, title: "First", progressPercent: 60 }),
      recordFor(202, { bookUid: "second", bookId: 2, title: "Second", progressPercent: 25 }),
    ];
    const remote = new Map([
      [101, [entry(101, 5001, [fakeRead(7001)])]],
      [202, [entry(202, 5002, [fakeRead(7002)])]],
    ]);
    const { deps } = applyHarness(records, remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    let completed = 0;
    const result = await planner.apply(preview.previewId, {
      onItemChange: (item) => {
        if (item.state === "done") completed += 1;
      },
      guard: async () => {
        if (completed > 0) throw new Error("Recovery consent was revoked.");
      },
    });

    expect(result.stopped).toBe("Recovery consent was revoked.");
    expect(result.retryAvailable).toBe(true);
  });

  it("reports every change as it starts and finishes", async () => {
    const remote = new Map([[101, [entry(101, 5001, [fakeRead(7001)])]]]);
    const { deps } = applyHarness([record()], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const seen: HardcoverRecoveryRunItem[] = [];
    const result = await planner.apply(preview.previewId, {
      onItemChange: (item) => {
        seen.push(item);
      },
    });

    expect(result.stopped).toBeNull();
    expect(seen).toEqual([
      expect.objectContaining({
        key: "101:position",
        hardcoverBookId: 101,
        change: "position",
        state: "active",
        reason: null,
      }),
      expect.objectContaining({
        key: "101:position",
        change: "position",
        state: "done",
        reason: "The position was filled on Hardcover.",
      }),
    ]);
    expect(seen[1]?.titles).toEqual(["Mixed evidence"]);
  });

  it("scopes a single-book re-check to that book's destination read", async () => {
    const records = [
      record({ bookUid: "first", bookId: 1, title: "First", progressPercent: 60 }),
      recordFor(202, { bookUid: "second", bookId: 2, title: "Second", progressPercent: 25 }),
      recordFor(303, { bookUid: "third", bookId: 3, title: "Third", progressPercent: 50 }),
    ];
    const remote = new Map([
      [101, []],
      [202, []],
      [303, []],
    ]);
    const { deps } = applyHarness(records, remote);
    const readDestinations = vi.spyOn(deps, "readDestinations");
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({}, { onlyBooks: new Set([202]) });

    expect(readDestinations).toHaveBeenCalledTimes(1);
    expect(readDestinations).toHaveBeenCalledWith([202]);
    expect(preview.items.map((item) => item.hardcoverBookId)).toEqual([202]);
  });

  it("adds one explicitly approved removal back and never its neighbours", async () => {
    const records = [
      record({
        bookUid: "first",
        bookId: 1,
        title: "First",
        progressPercent: 60,
        cachedEntries: [removedFrom(202, 101)],
      }),
      recordFor(202, {
        bookUid: "second",
        bookId: 2,
        title: "Second",
        progressPercent: 25,
        cachedEntries: [removedFrom(202, 202)],
      }),
    ];
    const remote = new Map([
      [101, []],
      [202, []],
    ]);
    const { deps, createEntry } = applyHarness(records, remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    expect(preview.items.map((item) => item.action)).toEqual(["exclude", "exclude"]);
    expect(preview.exceptions.map((issue) => issue.kind)).toEqual([
      "deliberate-removal",
      "deliberate-removal",
    ]);

    const untouched = await planner.apply(preview.previewId);
    expect(createEntry).not.toHaveBeenCalled();
    expect(untouched.outcomes).toEqual([]);

    const approved = await planner.apply(preview.previewId, {
      approvedBooks: new Set([101]),
    });

    expect(createEntry).toHaveBeenCalledTimes(1);
    expect(createEntry).toHaveBeenCalledWith({ bookId: 101, statusId: 2, editionId: 11 });
    expect(approved.outcomes[0]).toMatchObject({
      hardcoverBookId: 101,
      change: "entry",
      outcome: "completed",
    });
  });
});
