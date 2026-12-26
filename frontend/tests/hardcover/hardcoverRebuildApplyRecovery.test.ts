import { describe, expect, it, vi } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
} from "../../../electron/shared/hardcoverRebuild";
import { NOW, applyHarness, evidence, fakeRead } from "./rebuildFixtures";

function factsFor(remoteId: number) {
  return JSON.stringify({
    hardcoverBookId: remoteId,
    edition: { id: 11, format: "Hardcover", pages: 400 },
    editions: [{ id: 11, format: "Hardcover", pages: 400 }],
  });
}

function recordFor(
  remoteId: number,
  overrides: Record<string, unknown> = {},
): HardcoverRebuildEvidenceRecord {
  return evidence({
    link: { ...evidence().link, remoteId: String(remoteId), status: null },
    match: { editionId: 11, facts: factsFor(remoteId), updatedAt: NOW },
    cachedEntries: [],
    ...overrides,
  }) as unknown as HardcoverRebuildEvidenceRecord;
}

function entry(
  hardcoverBookId: number,
  userBookId: number,
  overrides: Partial<HardcoverRebuildDestinationEntry> = {},
): HardcoverRebuildDestinationEntry {
  return {
    bookId: hardcoverBookId,
    id: userBookId,
    status: null,
    rating: null,
    editionId: 11,
    reads: [],
    ...overrides,
  };
}

function undated(read: { startedAt: string | null; finishedAt: string | null }): boolean {
  return read.startedAt === null && read.finishedAt === null;
}

describe("HardcoverRebuildPlanner.apply entry and status recovery", () => {
  it("fills a blank status and clears only the read the write dated", async () => {
    const remote = new Map([
      [
        101,
        [
          entry(101, 5001, {
            reads: [
              fakeRead(7001, { progressPages: 240 }),
              fakeRead(7002, { startedAt: "2026-01-01" }),
            ],
          }),
        ],
      ],
    ]);
    const { deps, updateEntryStatus, clearReadDates } = applyHarness([recordFor(101)], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const result = await planner.apply(preview.previewId);

    expect(updateEntryStatus).toHaveBeenCalledTimes(1);
    expect(updateEntryStatus).toHaveBeenCalledWith(5001, 2);
    expect(clearReadDates).toHaveBeenCalledTimes(1);
    expect(clearReadDates).toHaveBeenCalledWith(7100);
    expect(result).toMatchObject({ completed: 1, skipped: 0, failed: 0, retryAvailable: false });
    expect(result.outcomes[0]).toMatchObject({ change: "status", outcome: "completed" });
    // The dated history the comparison saw stays; only the new read is undated.
    const reads = remote.get(101)?.[0]?.reads ?? [];
    expect(reads.find((read) => read.id === 7002)?.startedAt).toBe("2026-01-01");
    expect(reads.find((read) => read.id === 7100)).toMatchObject({
      startedAt: null,
      finishedAt: null,
    });
  });

  it("creates the missing entry with its status and edition, then fills the position", async () => {
    const remote = new Map<number, HardcoverRebuildDestinationEntry[]>([[101, []]]);
    const { deps, createEntry, insertUndatedRead, fillReadPosition } = applyHarness(
      [recordFor(101)],
      remote,
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    expect(preview.totals).toMatchObject({ addEntry: 1, positions: 1 });

    const result = await planner.apply(preview.previewId);

    expect(createEntry).toHaveBeenCalledTimes(1);
    expect(createEntry).toHaveBeenCalledWith({ bookId: 101, statusId: 2, editionId: 11 });
    expect(insertUndatedRead).toHaveBeenCalledTimes(1);
    expect(fillReadPosition).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ completed: 2, skipped: 0, failed: 0, retryAvailable: false });
    expect(result.outcomes.map((outcome) => outcome.change)).toEqual(["entry", "position"]);
    const created = remote.get(101)?.[0];
    expect(created).toMatchObject({ status: "Currently Reading", editionId: 11 });
    expect(created?.reads).toHaveLength(1);
    expect(created?.reads[0]).toMatchObject({
      progressPages: 240,
      startedAt: null,
      finishedAt: null,
    });
  });

  it("fails visibly when the clear refuses, then finishes the outstanding clear on retry", async () => {
    const remote = new Map([
      [101, [entry(101, 5001, { reads: [fakeRead(7001, { progressPages: 240 })] })]],
    ]);
    const { deps, updateEntryStatus, clearReadDates } = applyHarness([recordFor(101)], remote);
    clearReadDates.mockRejectedValueOnce(new Error("Hardcover kept a reading date"));
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ completed: 0, failed: 1, retryAvailable: true });
    expect(first.outcomes[0]).toMatchObject({ change: "status", outcome: "failed" });
    expect(first.outcomes[0]?.reason).toMatch(/date/i);
    expect(updateEntryStatus).toHaveBeenCalledTimes(1);

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 1, failed: 0, retryAvailable: false });
    // The retry clears the date the failed clear left behind and writes no second status.
    expect(clearReadDates).toHaveBeenNthCalledWith(2, 7100);
    expect(updateEntryStatus).toHaveBeenCalledTimes(1);
    expect((remote.get(101)?.[0]?.reads ?? []).every(undated)).toBe(true);
  });

  it("recovers a lost insert response without creating a second entry", async () => {
    const remote = new Map<number, HardcoverRebuildDestinationEntry[]>([[101, []]]);
    const { deps, createEntry, insertUndatedRead } = applyHarness([recordFor(101)], remote);
    const landedCreate = createEntry.getMockImplementation()!;
    createEntry.mockImplementationOnce(async (input) => {
      await landedCreate(input);
      throw new Error("Hardcover returned no data");
    });
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ failed: 1, retryAvailable: true });
    expect(first.outcomes.map((outcome) => outcome.change)).toEqual(["entry", "position"]);
    expect(first.outcomes[0]?.outcome).toBe("failed");
    expect(first.outcomes[1]).toMatchObject({ outcome: "skipped" });

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 2, failed: 0, retryAvailable: false });
    expect(createEntry).toHaveBeenCalledTimes(1);
    expect(second.outcomes[0]?.reason).toMatch(/already/i);
    expect(insertUndatedRead).toHaveBeenCalledTimes(1);
    expect(remote.get(101)).toHaveLength(1);
    expect(remote.get(101)?.[0]?.reads[0]).toMatchObject({ progressPages: 240 });
    expect((remote.get(101)?.[0]?.reads ?? []).every(undated)).toBe(true);
  });

  it("skips the status change when Hardcover already carries a different one", async () => {
    const remote = new Map([[101, [entry(101, 5001, { reads: [fakeRead(7001)] })]]]);
    const { deps, updateEntryStatus, fillReadPosition } = applyHarness([recordFor(101)], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    // Someone marks the book Read on Hardcover between the comparison and the approval.
    const live = remote.get(101)?.[0];
    if (live === undefined) throw new Error("fixture entry not found");
    live.status = "Read";

    const result = await planner.apply(preview.previewId);

    expect(updateEntryStatus).not.toHaveBeenCalled();
    expect(fillReadPosition).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: 0, skipped: 2, failed: 0 });
    expect(result.outcomes.map((outcome) => outcome.change)).toEqual(["status", "position"]);
    expect(result.outcomes[0]?.reason).toMatch(/changed/i);
  });

  it("fills the position before the status write so the server's new read cannot swallow it", async () => {
    const remote = new Map([[101, [entry(101, 5001, { reads: [fakeRead(7001)] })]]]);
    const { deps, updateEntryStatus, clearReadDates, fillReadPosition } = applyHarness(
      [recordFor(101)],
      remote,
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});
    expect(preview.totals).toMatchObject({ fillBlankStatus: 1, positions: 1 });

    const result = await planner.apply(preview.previewId);

    expect(result).toMatchObject({ completed: 2, failed: 0 });
    expect(fillReadPosition).toHaveBeenCalledWith(7001, 240);
    expect(updateEntryStatus).toHaveBeenCalledWith(5001, 2);
    expect(clearReadDates).toHaveBeenCalledWith(7100);
    // The position landed on the session that was already there, in place.
    expect(
      fillReadPosition.mock.invocationCallOrder[0]! <
        updateEntryStatus.mock.invocationCallOrder[0]!,
    ).toBe(true);
    const reads = remote.get(101)?.[0]?.reads ?? [];
    expect(reads.find((read) => read.id === 7001)).toMatchObject({ progressPages: 240 });
    expect(reads.every(undated)).toBe(true);
    expect(result.outcomes.map((outcome) => outcome.change)).toEqual(["status", "position"]);
  });

  it("does not re-add a book the reader may have removed on purpose", async () => {
    const remote = new Map<number, HardcoverRebuildDestinationEntry[]>([[101, []]]);
    const { deps, createEntry } = applyHarness([recordFor(101)], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    // A removal marker lands between the comparison and the approval.
    deps.loadEvidence = vi.fn(async () => [
      recordFor(101, {
        cachedEntries: [
          {
            accountId: 202,
            userBook: JSON.stringify({ hardcoverBookId: 101, removedOnSite: true }),
            updatedAt: NOW,
          },
        ],
      }),
    ]);

    const result = await planner.apply(preview.previewId);

    expect(createEntry).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: 0, skipped: 2, failed: 0, retryAvailable: false });
    expect(result.outcomes[0]?.reason).toMatch(/removed/i);
  });

  it("skips a status someone restored with dates ExoShelf cannot attribute", async () => {
    const remote = new Map([[101, [entry(101, 5001, { reads: [fakeRead(7001)] })]]]);
    const { deps, updateEntryStatus, clearReadDates } = applyHarness([recordFor(101)], remote);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    // Someone marks the book on Hardcover by hand; their read carries a date.
    const live = remote.get(101)?.[0];
    if (live === undefined) throw new Error("fixture entry not found");
    live.status = "Currently Reading";
    live.reads.push(fakeRead(7002, { startedAt: "2026-12-26" }));

    const result = await planner.apply(preview.previewId);

    expect(updateEntryStatus).not.toHaveBeenCalled();
    expect(clearReadDates).not.toHaveBeenCalled();
    expect(result).toMatchObject({ completed: 0, skipped: 2 });
    expect(result.outcomes[0]).toMatchObject({ change: "status", outcome: "skipped" });
    expect(result.outcomes[0]?.reason).toMatch(/date/i);
    expect(live.reads.find((read) => read.id === 7002)?.startedAt).toBe("2026-12-26");
  });

  it("remembers the dated read behind a lost status write and clears it on retry", async () => {
    const remote = new Map([[101, [entry(101, 5001, { reads: [fakeRead(7001)] })]]]);
    const { deps, updateEntryStatus, clearReadDates } = applyHarness([recordFor(101)], remote);
    const landedWrite = updateEntryStatus.getMockImplementation()!;
    updateEntryStatus.mockImplementationOnce(async (userBookId, statusId) => {
      await landedWrite(userBookId, statusId);
      throw new Error("Hardcover returned no data");
    });
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ failed: 1, retryAvailable: true });
    expect(first.outcomes[0]?.reason).toMatch(/status/i);

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 2, failed: 0, retryAvailable: false });
    // The retry clears the date the lost response left, then counts the
    // status as already done instead of writing it again.
    expect(clearReadDates).toHaveBeenCalledWith(7100);
    expect(updateEntryStatus).toHaveBeenCalledTimes(1);
    expect((remote.get(101)?.[0]?.reads ?? []).every(undated)).toBe(true);
  });

  it("remembers the dated read behind a lost insert response and clears it on retry", async () => {
    const remote = new Map<number, HardcoverRebuildDestinationEntry[]>([[101, []]]);
    const { deps, createEntry, clearReadDates } = applyHarness([recordFor(101)], remote);
    const landedCreate = createEntry.getMockImplementation()!;
    createEntry.mockImplementationOnce(async (input) => {
      await landedCreate(input);
      // The live server may date a read behind the insert's status.
      remote.get(101)?.[0]?.reads.push(fakeRead(7150, { startedAt: "2026-12-27" }));
      throw new Error("Hardcover returned no data");
    });
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    const first = await planner.apply(preview.previewId);

    expect(first).toMatchObject({ failed: 1, retryAvailable: true });

    const second = await planner.apply(preview.previewId);

    expect(second).toMatchObject({ completed: 2, failed: 0, retryAvailable: false });
    expect(clearReadDates).toHaveBeenCalledWith(7150);
    expect(createEntry).toHaveBeenCalledTimes(1);
    expect((remote.get(101)?.[0]?.reads ?? []).every(undated)).toBe(true);
  });
});
