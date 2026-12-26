import { describe, expect, it, vi } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildDestinationRead,
  HardcoverRebuildEvidenceRecord,
} from "../../../electron/shared/hardcoverRebuild";
import { NOW, evidence, harness } from "./rebuildFixtures";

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
  reads: HardcoverRebuildDestinationRead[],
): HardcoverRebuildDestinationEntry {
  return {
    bookId: hardcoverBookId,
    id: userBookId,
    status: null,
    rating: null,
    editionId: 11,
    reads,
  };
}

function blankRead(id: number, overrides: Record<string, unknown> = {}) {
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

function applyHarness(
  records: HardcoverRebuildEvidenceRecord[],
  remote: Map<number, HardcoverRebuildDestinationEntry[]>,
) {
  const base = harness(records);
  const insertUndatedRead = vi.fn(async (userBookId: number) => {
    const readId = 7100 + userBookId;
    for (const entries of remote.values()) {
      for (const row of entries) {
        if (row.id === userBookId) row.reads.push(blankRead(readId));
      }
    }
    return readId;
  });
  const fillReadPosition = vi.fn(async (readId: number, page: number) => {
    for (const entries of remote.values()) {
      for (const row of entries) {
        const read = row.reads.find((candidate) => candidate.id === readId);
        if (read !== undefined) read.progressPages = page;
      }
    }
  });
  const deps = {
    ...base.deps,
    readDestination: vi.fn(async (bookId: number) => {
      const rows = remote.get(bookId);
      if (rows === undefined) throw new Error("fixture lookup failed");
      return rows;
    }),
    insertUndatedRead,
    fillReadPosition,
  };
  return { deps, insertUndatedRead, fillReadPosition };
}

describe("HardcoverRebuildPlanner.apply", () => {
  it("fills one gap by inserting a read with no dates and no fabricated history", async () => {
    const remote = new Map([[101, [entry(101, 5001, [])]]]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness([record()], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const result = await planner.apply(preview.previewId);

    expect(insertUndatedRead).toHaveBeenCalledTimes(1);
    expect(insertUndatedRead).toHaveBeenCalledWith(5001);
    expect(fillReadPosition).toHaveBeenCalledTimes(1);
    expect(fillReadPosition).toHaveBeenCalledWith(7100 + 5001, 240);
    expect(result).toMatchObject({
      completed: 1,
      skipped: 0,
      failed: 0,
      retryAvailable: false,
    });
    expect(result.outcomes[0]).toMatchObject({
      hardcoverBookId: 101,
      outcome: "completed",
    });
    expect(result.outcomes[0]?.titles).toEqual(["Mixed evidence"]);
  });

  it("fills an existing blank session in place without touching other sessions", async () => {
    const remote = new Map([[101, [entry(101, 5001, [blankRead(7001)])]]]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness([record()], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const result = await planner.apply(preview.previewId);

    expect(insertUndatedRead).not.toHaveBeenCalled();
    expect(fillReadPosition).toHaveBeenCalledWith(7001, 240);
    expect(result.completed).toBe(1);
  });

  it("treats an approved read that already carries the approved page as done", async () => {
    const remote = new Map([[101, [entry(101, 5001, [blankRead(7001)])]]]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness([record()], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    // The write landed but its response was lost before the summary could show it.
    remote.set(101, [entry(101, 5001, [blankRead(7001, { progressPages: 240 })])]);

    const result = await planner.apply(preview.previewId);

    expect(insertUndatedRead).not.toHaveBeenCalled();
    expect(fillReadPosition).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: 1, skipped: 0, failed: 0 });
    expect(result.outcomes[0]?.reason).toMatch(/already/i);
  });

  it("retries only the remaining approved gap after a partial failure", async () => {
    const records = [
      record({ bookUid: "first", bookId: 1, title: "First", progressPercent: 60 }),
      recordFor(202, {
        bookUid: "second",
        bookId: 2,
        title: "Second",
        progressPercent: 25,
      }),
    ];
    const remote = new Map([
      [101, [entry(101, 5001, [blankRead(7001)])]],
      [202, [entry(202, 5002, [blankRead(7002)])]],
    ]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness(records, remote);
    fillReadPosition.mockRejectedValueOnce(new Error("Hardcover could not save the position"));
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ completed: 1, failed: 1, retryAvailable: true });
    expect(first.outcomes.map((outcome) => outcome.outcome)).toEqual(["failed", "completed"]);
    expect(first.outcomes[0]?.reason).toMatch(/save/i);
    expect(fillReadPosition.mock.calls).toEqual([
      [7001, 240],
      [7002, 100],
    ]);

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 2, failed: 0, retryAvailable: false });
    // Only the failed gap is written again; the finished one is read back as done.
    expect(insertUndatedRead).not.toHaveBeenCalled();
    expect(fillReadPosition.mock.calls.slice(2)).toEqual([[7001, 240]]);
    expect(remote.get(101)?.[0]?.reads[0]?.progressPages).toBe(240);
    expect(remote.get(202)?.[0]?.reads[0]?.progressPages).toBe(100);
  });

  it("keeps a landed insert and fills it on retry instead of inserting again", async () => {
    const remote = new Map([[101, [entry(101, 5001, [])]]]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness([record()], remote);
    fillReadPosition.mockRejectedValueOnce(new Error("Hardcover could not save the position"));
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ completed: 0, failed: 1, retryAvailable: true });
    expect(insertUndatedRead).toHaveBeenCalledTimes(1);

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 1, failed: 0, retryAvailable: false });
    expect(insertUndatedRead).toHaveBeenCalledTimes(1);
    expect(fillReadPosition.mock.calls).toEqual([
      [12101, 240],
      [12101, 240],
    ]);
  });

  it("skips entries that changed or grew dates instead of rewriting them", async () => {
    const records = [
      record({ bookUid: "moved", bookId: 1, title: "Moved", progressPercent: 60 }),
      recordFor(202, { bookUid: "dated", bookId: 2, title: "Dated", progressPercent: 25 }),
    ];
    const remote = new Map([
      [101, [entry(101, 5001, [blankRead(7001)])]],
      [202, [entry(202, 5002, [blankRead(7002)])]],
    ]);
    const { deps, insertUndatedRead, fillReadPosition } = applyHarness(records, remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    expect(preview.items.map((item) => item.positionProposal !== null)).toEqual([true, true]);
    remote.set(101, [entry(101, 5001, [blankRead(7001, { progressPages: 999 })])]);
    remote.set(202, [entry(202, 5002, [blankRead(7002, { startedAt: "2026-01-01" })])]);

    const result = await planner.apply(preview.previewId);

    expect(insertUndatedRead).not.toHaveBeenCalled();
    expect(fillReadPosition).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: 0, skipped: 2, failed: 0, retryAvailable: false });
    expect(result.outcomes[0]?.reason).toMatch(/changed/i);
    expect(result.outcomes[1]?.reason).toMatch(/date/i);
  });

  it("stops on sign-out and account changes instead of writing", async () => {
    const records = [
      record({ bookUid: "first", bookId: 1, title: "First", progressPercent: 60 }),
      recordFor(202, { bookUid: "second", bookId: 2, title: "Second", progressPercent: 25 }),
    ];
    const remote = new Map([
      [101, [entry(101, 5001, [blankRead(7001)])]],
      [202, [entry(202, 5002, [blankRead(7002)])]],
    ]);
    const { deps, fillReadPosition } = applyHarness(records, remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    // The device loses the account halfway through the approved list.
    let activeCalls = 0;
    deps.destinationActive = vi.fn(async () => {
      activeCalls += 1;
      return activeCalls < 3;
    });
    const result = await planner.apply(preview.previewId);

    // The lost account leaves one approved gap outstanding: retry stays offered.
    expect(result).toMatchObject({ completed: 1, failed: 0, retryAvailable: true });
    expect(result.skipped).toBe(1);
    expect(result.outcomes[1]?.outcome).toBe("skipped");
    expect(result.outcomes[1]?.reason).toMatch(/account changed/i);
    expect(fillReadPosition).toHaveBeenCalledTimes(1);

    deps.destinationActive = vi.fn(async () => false);
    await expect(planner.apply(preview.previewId)).rejects.toThrow(/account changed/i);
    expect(fillReadPosition).toHaveBeenCalledTimes(1);
  });

  it("binds the approval to the preview and refuses stale or unknown previews", async () => {
    const remote = new Map([[101, [entry(101, 5001, [blankRead(7001)])]]]);
    const { deps, fillReadPosition } = applyHarness([record()], remote);
    const planner = new HardcoverRebuildPlanner(deps);

    await expect(planner.apply("123e4567-e89b-42d3-a456-426614174000")).rejects.toThrow(/compare/i);

    const preview = await planner.preview({});
    planner.handleEvent("hardcover-settings-changed");
    await expect(planner.apply(preview.previewId)).rejects.toThrow(/compare/i);

    const fresh = await planner.preview({});
    let epoch = 7;
    deps.identityEpoch = vi.fn(() => epoch);
    epoch = 8;
    await expect(planner.apply(fresh.previewId)).rejects.toThrow(/compare/i);
    expect(fillReadPosition).not.toHaveBeenCalled();
    expect(deps.insertUndatedRead).not.toHaveBeenCalled();
  });

  it("reports completed, skipped and failed totals with one reason per book", async () => {
    const records = [
      record({ bookUid: "done", bookId: 1, title: "Done", progressPercent: 60 }),
      recordFor(202, { bookUid: "moved", bookId: 2, title: "Moved", progressPercent: 50 }),
      recordFor(303, { bookUid: "flaky", bookId: 3, title: "Flaky", progressPercent: 25 }),
    ];
    const remote = new Map([
      [101, [entry(101, 5001, [blankRead(7001)])]],
      [202, [entry(202, 5002, [blankRead(7002)])]],
      [303, [entry(303, 5003, [blankRead(7003)])]],
    ]);
    const { deps, fillReadPosition } = applyHarness(records, remote);
    fillReadPosition.mockImplementation(async (readId: number, page: number) => {
      if (readId === 7003) throw new Error("Hardcover could not save the position");
      void page;
    });
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    expect(preview.totals.positions).toBe(3);
    remote.set(202, [entry(202, 5002, [blankRead(7002, { progressPages: 999 })])]);

    const result = await planner.apply(preview.previewId);

    expect(result).toMatchObject({ completed: 1, skipped: 1, failed: 1, retryAvailable: true });
    expect(result.outcomes.map((outcome) => [outcome.titles[0], outcome.outcome])).toEqual([
      ["Done", "completed"],
      ["Moved", "skipped"],
      ["Flaky", "failed"],
    ]);
    expect(result.outcomes.every((outcome) => outcome.reason !== null)).toBe(true);
    expect(fillReadPosition).toHaveBeenCalledTimes(2);
  });
});
