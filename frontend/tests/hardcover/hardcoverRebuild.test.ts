import { describe, expect, it, vi } from "vitest";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import { NOW, evidence, harness } from "./rebuildFixtures";

describe("HardcoverRebuildPlanner", () => {
  it("shows device progress rounded to a whole percent", async () => {
    const { deps } = harness([evidence({ progressPercent: 79.09407665505228 })]);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]?.evidence.join(" ")).toContain("On this device: 79%");
    expect(preview.items[0]?.evidence.join(" ")).not.toContain("79.094");
  });

  it("uses local progress ahead of stale cached status and excludes match-only and zero-only records", async () => {
    const records = [
      evidence(),
      evidence({
        bookUid: "match-only",
        bookId: 2,
        title: "Match only",
        progressPercent: null,
        progressUpdatedAt: null,
        link: null,
        match: {
          editionId: 22,
          facts: JSON.stringify({ hardcoverBookId: 102 }),
          updatedAt: NOW,
        },
        cachedEntries: [],
      }),
      evidence({
        bookUid: "zero-only",
        bookId: 3,
        title: "Zero only",
        progressPercent: 0,
        link: { ...evidence().link, remoteId: "103", status: null },
        match: {
          editionId: 33,
          facts: JSON.stringify({ hardcoverBookId: 103 }),
          updatedAt: NOW,
        },
        cachedEntries: [],
      }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.destination).toEqual({ accountId: 202, username: "Elsewhere" });
    expect(preview.totals).toMatchObject({ addEntry: 1, excluded: 2, exceptions: 0 });
    expect(preview.items).toHaveLength(3);
    expect(preview.items[0]).toMatchObject({
      hardcoverBookId: 101,
      action: "add-entry",
      proposedStatus: "Currently Reading",
      destination: "missing",
      editionId: 11,
    });
    expect(preview.items[0]?.evidence.join(" ")).toContain("60%");
    expect(preview.items[0]?.evidence.join(" ")).toContain("Did Not Finish");
    expect(preview.items.slice(1).map((item) => item.action)).toEqual(["exclude", "exclude"]);
    expect(readDestination).toHaveBeenCalledTimes(1);
    expect(readDestination).toHaveBeenCalledWith(101);
    expect(preview.limitations.join(" ")).toContain("restored without reading dates");
    expect(preview.limitations.join(" ")).not.toMatch(/tokens|date-neutral|destination|lookup/i);
  });

  it("distinguishes blank fields, preserved values, and failed destination lookups", async () => {
    const records = [
      evidence({
        bookUid: "blank",
        bookId: 10,
        title: "Blank destination",
        link: { ...evidence().link, remoteId: "201" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 201 }), updatedAt: NOW },
      }),
      evidence({
        bookUid: "populated",
        bookId: 11,
        title: "Populated destination",
        link: { ...evidence().link, remoteId: "202" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 202 }), updatedAt: NOW },
      }),
      evidence({
        bookUid: "failed",
        bookId: 12,
        title: "Failed lookup",
        link: { ...evidence().link, remoteId: "203" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 203 }), updatedAt: NOW },
      }),
    ];
    const { deps } = harness(records);
    deps.readDestination = vi.fn(async (bookId: number) => {
      if (bookId === 201) {
        return [{ bookId, id: 5001, status: null, rating: null, editionId: null, reads: [] }];
      }
      if (bookId === 202) {
        return [
          {
            bookId,
            id: 5002,
            status: "Did Not Finish",
            rating: 4.5,
            editionId: 88,
            reads: [
              {
                id: 7001,
                progress: 0,
                progressPages: 0,
                editionId: 88,
                startedAt: "2026-01-01",
                finishedAt: null,
              },
            ],
          },
        ];
      }
      throw new Error("fixture unavailable");
    });
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.totals).toMatchObject({
      fillBlankStatus: 1,
      preserved: 1,
      excluded: 1,
      exceptions: 1,
    });
    expect(preview.items[0]).toMatchObject({
      action: "fill-blank-status",
      destination: "existing",
      proposedStatus: "Currently Reading",
      readState: "no-read",
    });
    expect(preview.items[0]?.blankFields).toEqual(["status", "rating", "edition"]);
    expect(preview.items[1]).toMatchObject({ action: "preserve", destination: "existing" });
    expect(preview.items[1]?.preservedValues.join(" ")).toContain("Did Not Finish");
    expect(preview.items[1]?.preservedValues.join(" ")).toContain("0 pages");
    expect(preview.items[1]?.preservedValues.join(" ")).toContain("started: 2026-01-01");
    expect(preview.items[1]?.readState).toBe("populated-position");
    expect(preview.items[2]).toMatchObject({ destination: "lookup-failed", action: "exclude" });
    expect(preview.exceptions[0]).toMatchObject({
      kind: "lookup-failed",
      hardcoverBookId: 203,
    });
  });

  it("requires matching source confirmation for cached-only status", async () => {
    const records = [
      evidence({
        bookUid: "cached-only",
        progressPercent: null,
        progressUpdatedAt: null,
        link: { ...evidence().link, remoteId: "301", status: null },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 301 }), updatedAt: NOW },
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({
              hardcoverBookId: 301,
              status: "Paused",
              userBookId: 9001,
            }),
            updatedAt: NOW,
          },
        ],
      }),
      evidence({
        bookUid: "completed",
        bookId: 2,
        progressPercent: 100,
        link: { ...evidence().link, remoteId: "302" },
        match: { editionId: 12, facts: JSON.stringify({ hardcoverBookId: 302 }), updatedAt: NOW },
        cachedEntries: [],
      }),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const unconfirmed = await planner.preview({});
    expect(unconfirmed.items[0]).toMatchObject({ action: "exclude", proposedStatus: null });
    expect(unconfirmed.exceptions).toContainEqual(
      expect.objectContaining({ kind: "source-confirmation-required", sourceAccountId: 101 }),
    );
    expect(unconfirmed.totals.addEntry).toBe(1);
    expect(unconfirmed.items[1]).toMatchObject({
      hardcoverBookId: 302,
      action: "add-entry",
      proposedStatus: "Read",
    });

    const confirmed = await planner.preview({ confirmedSourceAccountId: 101 });
    expect(confirmed.items[0]).toMatchObject({
      action: "add-entry",
      proposedStatus: "Paused",
      destination: "missing",
    });
    expect(confirmed.exceptions).not.toContainEqual(
      expect.objectContaining({ kind: "source-confirmation-required" }),
    );
    await expect(planner.preview({ confirmedSourceAccountId: 202 })).rejects.toThrow(/source/i);
  });

  it("groups by Hardcover book and refuses ambiguous evidence", async () => {
    const records = [
      evidence({
        bookUid: "duplicate-a",
        link: { ...evidence().link, remoteId: "401" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 401 }), updatedAt: NOW },
        cachedEntries: [],
      }),
      evidence({
        bookUid: "duplicate-b",
        bookId: 2,
        title: "Duplicate B",
        link: { ...evidence().link, remoteId: "401" },
        match: { editionId: 12, facts: JSON.stringify({ hardcoverBookId: 401 }), updatedAt: NOW },
        cachedEntries: [],
      }),
      evidence({
        bookUid: "mismatched",
        bookId: 3,
        link: { ...evidence().link, remoteId: "402" },
        match: { editionId: 13, facts: JSON.stringify({ hardcoverBookId: 403 }), updatedAt: NOW },
        cachedEntries: [],
      }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(readDestination).not.toHaveBeenCalled();
    expect(preview.items).toHaveLength(2);
    expect(preview.items).toContainEqual(
      expect.objectContaining({
        hardcoverBookId: 401,
        action: "exclude",
        bookUids: ["duplicate-a", "duplicate-b"],
      }),
    );
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 401 }),
        expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 402 }),
      ]),
    );
  });

  it("protects deliberate removals and duplicate destination entries", async () => {
    const destinationCache = (bookId: number, userBook: Record<string, unknown>) => [
      {
        accountId: 202,
        userBook: JSON.stringify({ hardcoverBookId: bookId, ...userBook }),
        updatedAt: NOW,
      },
    ];
    const records = [
      evidence({
        bookUid: "removed",
        link: { ...evidence().link, remoteId: "501" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 501 }), updatedAt: NOW },
        cachedEntries: destinationCache(501, { removedOnSite: true }),
      }),
      evidence({
        bookUid: "remembered",
        bookId: 2,
        link: { ...evidence().link, remoteId: "502" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 502 }), updatedAt: NOW },
        cachedEntries: destinationCache(502, { userBookId: 9002, removedOnSite: false }),
      }),
      evidence({
        bookUid: "source-removed",
        bookId: 3,
        link: { ...evidence().link, remoteId: "503" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 503 }), updatedAt: NOW },
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({
              hardcoverBookId: 503,
              removedOnSite: true,
              status: "Did Not Finish",
            }),
            updatedAt: NOW,
          },
        ],
      }),
      evidence({
        bookUid: "duplicate-destination",
        bookId: 4,
        link: { ...evidence().link, remoteId: "504" },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 504 }), updatedAt: NOW },
        cachedEntries: [],
      }),
    ];
    const { deps } = harness(records);
    deps.readDestination = vi.fn(async (bookId: number) => {
      if (bookId !== 504) return [];
      return [
        { bookId, id: 1, status: null, rating: null, editionId: null, reads: [] },
        { bookId, id: 2, status: "Read", rating: null, editionId: null, reads: [] },
      ];
    });
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items.find((item) => item.hardcoverBookId === 501)).toMatchObject({
      action: "exclude",
      destination: "missing",
    });
    expect(preview.items.find((item) => item.hardcoverBookId === 502)?.action).toBe("exclude");
    expect(preview.items.find((item) => item.hardcoverBookId === 503)?.action).toBe("add-entry");
    expect(preview.items.find((item) => item.hardcoverBookId === 504)?.action).toBe("exclude");
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "deliberate-removal", hardcoverBookId: 501 }),
        expect.objectContaining({ kind: "deliberate-removal", hardcoverBookId: 502 }),
        expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 504 }),
      ]),
    );
    expect(preview.totals.addEntry).toBe(1);
  });

  it("distinguishes cancelled, missing, and invalidated main-owned previews", async () => {
    const { deps, readDestination } = harness([evidence()]);
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    expect(planner.cancel("another-preview")).toBe("missing");
    expect(planner.cancel(preview.previewId)).toBe("cancelled");
    expect(planner.cancel(preview.previewId)).toBe("missing");
    const second = await planner.preview({});
    planner.invalidate();
    expect(planner.cancel(second.previewId)).toBe("stale");
    expect(planner.cancel(second.previewId)).toBe("missing");
    expect(readDestination).toHaveBeenCalledTimes(2);
  });

  it("does not store a preview when identity changes during a lookup", async () => {
    const { deps } = harness([evidence()]);
    let epoch = 7;
    let accountId = 202;
    deps.identityEpoch = () => epoch;
    deps.verifiedAccountId = () => accountId;
    let release: ((value: []) => void) | undefined;
    deps.readDestination = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);

    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.readDestination).toHaveBeenCalled());
    const rejection = expect(pending).rejects.toThrow(/account changed/i);
    epoch = 8;
    accountId = 303;
    planner.invalidate();
    release?.([]);

    await rejection;
    expect(planner.cancel("preview-1")).toBe("missing");
  });

  it("reports pending and malformed evidence without adopting it", async () => {
    const pending = (bookUid: string, progressPercent: number) => ({
      bookUid,
      provider: "hardcover",
      progressPercent,
      queuedAt: NOW,
    });
    const records = [
      evidence({
        bookUid: "pending-with-progress",
        link: { ...evidence().link, remoteId: "601", status: null },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 601 }), updatedAt: NOW },
        cachedEntries: [],
        pendingProgress: pending("pending-with-progress", 42),
      }),
      evidence({
        bookUid: "pending-only",
        bookId: 2,
        progressPercent: null,
        link: { ...evidence().link, remoteId: "602", status: null },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 602 }), updatedAt: NOW },
        cachedEntries: [],
        pendingProgress: pending("pending-only", 42),
      }),
      evidence({
        bookUid: "malformed",
        bookId: 3,
        progressPercent: null,
        link: { ...evidence().link, remoteId: "603", status: null },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 603 }), updatedAt: NOW },
        cachedEntries: [{ accountId: 101, userBook: "{", updatedAt: NOW }],
      }),
      evidence({
        bookUid: "invalid-progress",
        bookId: 4,
        progressPercent: 101,
        link: { ...evidence().link, remoteId: "604", status: null },
        match: { editionId: 11, facts: JSON.stringify({ hardcoverBookId: 604 }), updatedAt: NOW },
        cachedEntries: [],
      }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items.find((item) => item.hardcoverBookId === 601)?.action).toBe("add-entry");
    expect(preview.items.find((item) => item.hardcoverBookId === 602)).toMatchObject({
      action: "exclude",
      proposedStatus: null,
    });
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "pending-progress", hardcoverBookId: 601 }),
        expect.objectContaining({ kind: "pending-progress", hardcoverBookId: 602 }),
        expect.objectContaining({ kind: "invalid-evidence", hardcoverBookId: 603 }),
        expect.objectContaining({ kind: "invalid-evidence", hardcoverBookId: 604 }),
      ]),
    );
    expect(readDestination).toHaveBeenCalledTimes(1);
    expect(readDestination).toHaveBeenCalledWith(601);
  });
});
