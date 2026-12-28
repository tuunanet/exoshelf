import { describe, expect, it } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type {
  HardcoverRebuildDestinationEntry,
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

function read(id: number, overrides: Record<string, unknown> = {}) {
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

describe("HardcoverRebuildPlanner recovery summary", () => {
  it("approves the missing entry with its status, edition and position in one item", async () => {
    const { deps } = harness([recordFor(101, { progressPercent: 60 })]);
    deps.readDestination = async () => [];
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items).toHaveLength(1);
    const item = preview.items[0]!;
    expect(item.action).toBe("add-entry");
    expect(item.proposedStatus).toBe("Currently Reading");
    expect(item.statusProposal).toEqual({ userBookId: null, statusId: 2 });
    expect(item.positionProposal).toEqual({ userBookId: null, page: 240 });
    expect(item.datedReadIds).toEqual([]);
    expect(preview.totals).toMatchObject({ addEntry: 1, fillBlankStatus: 0, positions: 1 });
  });

  it("approves a blank status with the entry id and protects existing reading dates", async () => {
    const record = recordFor(101, {
      progressPercent: 60,
      cachedEntries: [
        {
          accountId: 101,
          userBook: JSON.stringify({
            hardcoverBookId: 101,
            status: "Currently Reading",
            userBookId: 5001,
          }),
          updatedAt: NOW,
        },
      ],
    });
    const { deps } = harness([record]);
    deps.readDestination = async () => [
      entry(101, 5001, {
        reads: [read(7001), read(7002, { startedAt: "2026-01-01" })],
      }),
    ];
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    const item = preview.items[0]!;
    expect(item.action).toBe("fill-blank-status");
    expect(item.statusProposal).toEqual({ userBookId: 5001, statusId: 2 });
    expect(item.datedReadIds).toEqual([7002]);
    expect(preview.totals).toMatchObject({ addEntry: 0, fillBlankStatus: 1 });
  });

  it("approves no status change for a populated entry", async () => {
    const record = recordFor(101, { progressPercent: 60 });
    const { deps } = harness([record]);
    deps.readDestination = async () => [
      entry(101, 5001, { status: "Currently Reading", reads: [read(7001)] }),
    ];
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    const item = preview.items[0]!;
    expect(item.action).toBe("preserve");
    expect(item.statusProposal).toBeNull();
    expect(item.positionProposal).toEqual({ userBookId: 5001, page: 240 });
    expect(preview.totals).toMatchObject({ fillBlankStatus: 0, positions: 1 });
  });
});
