import { describe, expect, it } from "vite-plus/test";

import { planPosition } from "../../../electron/main/hardcoverRebuildProjection";
import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
  HardcoverRebuildStatus,
} from "../../../electron/shared/hardcoverRebuild";
import { NOW, evidence, harness } from "./rebuildFixtures";
import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";

const PAGES = 400;

function facts(overrides: Record<string, unknown> = {}) {
  return {
    hardcoverBookId: 101,
    edition: { id: 11, format: "Hardcover", pages: PAGES },
    editions: [{ id: 11, format: "Hardcover", pages: PAGES }],
    ...overrides,
  };
}

function record(overrides: Record<string, unknown> = {}): HardcoverRebuildEvidenceRecord {
  return evidence({
    match: { editionId: 11, facts: JSON.stringify(facts()), updatedAt: NOW },
    ...overrides,
  }) as unknown as HardcoverRebuildEvidenceRecord;
}

function entry(overrides: Partial<HardcoverRebuildDestinationEntry> = {}) {
  return {
    bookId: 101,
    id: 5001,
    status: null,
    rating: null,
    editionId: 11,
    reads: [],
    ...overrides,
  } satisfies HardcoverRebuildDestinationEntry;
}

function blankRead(overrides: Record<string, unknown> = {}) {
  return {
    id: 7001,
    progress: null,
    progressPages: null,
    editionId: null,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

const READING: HardcoverRebuildStatus = "Currently Reading";

describe("planPosition", () => {
  it("offers a new reading session with the converted page for a mid-book match", () => {
    const plan = planPosition(record(), entry(), READING);
    expect(plan).toEqual({
      action: "offer",
      userBookId: 5001,
      page: 240,
      mode: "new-read",
    });
  });

  it("offers to fill the single blank reading session in place", () => {
    const plan = planPosition(record(), entry({ reads: [blankRead()] }), READING);
    expect(plan).toEqual({
      action: "offer",
      userBookId: 5001,
      page: 240,
      mode: "existing-read",
    });
  });

  it("preserves an explicit zero and a populated position", () => {
    expect(
      planPosition(record(), entry({ reads: [blankRead({ progressPages: 0 })] }), READING),
    ).toBeNull();
    expect(
      planPosition(record(), entry({ reads: [blankRead({ progressPages: 12 })] }), READING),
    ).toBeNull();
    expect(
      planPosition(record(), entry({ reads: [blankRead({ progress: 0 })] }), READING),
    ).toBeNull();
    expect(planPosition(record({ progressPercent: 0 }), entry(), READING)).toBeNull();
    expect(planPosition(record({ progressPercent: null }), entry(), READING)).toBeNull();
  });

  it("skips a different or unknown destination edition", () => {
    const plan = planPosition(record(), entry({ editionId: 999 }), READING);
    expect(plan).toMatchObject({ action: "skip" });
    expect((plan as { reason: string }).reason).toMatch(/edition/i);

    const unknown = planPosition(record(), entry({ editionId: null }), READING);
    expect(unknown).toMatchObject({ action: "skip" });
    expect((unknown as { reason: string }).reason).toMatch(/edition/i);

    const readDrift = planPosition(
      record(),
      entry({ reads: [blankRead({ editionId: 999 })] }),
      READING,
    );
    expect(readDrift).toMatchObject({ action: "skip" });
  });

  it("skips audiobooks and editions without a reliable page count", () => {
    const audio = record({
      match: {
        editionId: 11,
        facts: JSON.stringify(
          facts({
            edition: { id: 11, format: "Audiobook", pages: null },
            editions: [{ id: 11, format: "Audiobook", pages: null }],
          }),
        ),
        updatedAt: NOW,
      },
    });
    const audioPlan = planPosition(audio, entry(), READING);
    expect(audioPlan).toMatchObject({ action: "skip" });
    expect((audioPlan as { reason: string }).reason).toMatch(/audiobook/i);

    const noPages = record({
      match: {
        editionId: 11,
        facts: JSON.stringify(
          facts({
            edition: { id: 11, format: "Paperback", pages: null },
            editions: [{ id: 11, format: "Paperback", pages: null }],
          }),
        ),
        updatedAt: NOW,
      },
    });
    const noPagesPlan = planPosition(noPages, entry(), READING);
    expect(noPagesPlan).toMatchObject({ action: "skip" });
    expect((noPagesPlan as { reason: string }).reason).toMatch(/edition|long/i);
  });

  it("skips a blank session that already carries dates instead of rewriting it", () => {
    const plan = planPosition(
      record(),
      entry({ reads: [blankRead({ startedAt: "2026-01-01" })] }),
      READING,
    );
    expect(plan).toMatchObject({ action: "skip" });
    expect((plan as { reason: string }).reason).toMatch(/date/i);
  });

  it("keeps status recovery but skips the finished position when no finish date exists", () => {
    const plan = planPosition(record({ progressPercent: 100 }), entry(), "Read");
    expect(plan).toMatchObject({ action: "skip" });
    expect((plan as { reason: string }).reason).toMatch(/finish|date/i);
  });

  it("skips statuses that do not carry an open reading position", () => {
    for (const status of ["Read", "Want to Read", "Did Not Finish"] as const) {
      const plan = planPosition(record(), entry({ status }), READING);
      expect(plan).toMatchObject({ action: "skip" });
      expect((plan as { reason: string }).reason).toMatch(/status|marks|reading/i);
    }
    expect(planPosition(record(), entry({ status: "Paused" }), READING)).toMatchObject({
      action: "offer",
    });
    expect(planPosition(record(), entry({ status: "Currently Reading" }), READING)).toMatchObject({
      action: "offer",
    });
  });

  it("fails closed on malformed evidence, missing matches, and crowded destinations", () => {
    const malformed = planPosition(
      record({ match: { editionId: 11, facts: "{not json", updatedAt: NOW } }),
      entry(),
      READING,
    );
    expect(malformed).toMatchObject({ action: "skip" });

    const noMatch = planPosition(record({ match: null }), entry(), READING);
    expect(noMatch).toMatchObject({ action: "skip" });

    const crowded = planPosition(
      record(),
      entry({ reads: [blankRead(), blankRead({ id: 7002 })] }),
      READING,
    );
    expect(crowded).toMatchObject({ action: "skip" });

    const missingMatch = planPosition(record({ match: null }), null, READING);
    expect(missingMatch).toMatchObject({ action: "skip" });
  });

  it("plans the position of an entry an approved apply will create", () => {
    expect(planPosition(record(), null, READING)).toEqual({
      action: "offer",
      userBookId: null,
      page: 240,
      mode: "new-entry",
    });
  });
});

describe("HardcoverRebuildPlanner position summary", () => {
  it("summarizes offered positions and explains skipped ones without inventing writes", async () => {
    const records = [
      record({ bookUid: "offered", bookId: 1, title: "Offered" }),
      record({
        bookUid: "finished",
        bookId: 2,
        title: "Finished",
        progressPercent: 100,
        link: { ...evidence().link, remoteId: "201", status: null },
        match: {
          editionId: 11,
          facts: JSON.stringify({ hardcoverBookId: 201 }),
          updatedAt: NOW,
        },
      }),
    ];
    const { deps } = harness(records);
    deps.readDestination = async (bookId: number) => [
      entry({
        bookId,
        id: bookId === 101 ? 5001 : 5002,
        status: null,
        reads: bookId === 201 ? [] : [],
      }),
    ];
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    const offered = preview.items.find((item) => item.hardcoverBookId === 101);
    const finished = preview.items.find((item) => item.hardcoverBookId === 201);
    expect(offered?.positionProposal).toEqual({
      userBookId: 5001,
      page: 240,
    });
    expect(offered?.positionSkipReason).toBeNull();
    expect(finished?.positionProposal).toBeNull();
    expect(finished?.positionSkipReason).toMatch(/finish|date/i);
    expect(preview.totals.positions).toBe(1);
  });
});
