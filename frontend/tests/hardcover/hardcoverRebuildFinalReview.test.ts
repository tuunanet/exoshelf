import { describe, expect, it, vi } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import type { HardcoverRebuildDestinationResult } from "../../../electron/main/hardcoverRebuildBatch";
import { NOW, evidence, harness } from "./rebuildFixtures";

function withBook(bookUid: string, bookId: number, overrides: Record<string, unknown> = {}) {
  return evidence({
    bookUid,
    bookId,
    link: { ...evidence().link, bookUid, remoteId: String(bookId), status: null },
    match: {
      editionId: 11,
      facts: JSON.stringify({ hardcoverBookId: bookId }),
      updatedAt: NOW,
    },
    cachedEntries: [],
    ...overrides,
  });
}

describe("HardcoverRebuildPlanner final review regressions", () => {
  it("rejects deferred evidence after account change before any lookup", async () => {
    const { deps, readDestination } = harness([evidence()]);
    let accountId = 202;
    deps.verifiedAccountId = () => accountId;
    let release!: (records: ReturnType<typeof evidence>[]) => void;
    deps.loadEvidence = vi.fn(
      () =>
        new Promise<ReturnType<typeof evidence>[]>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.loadEvidence).toHaveBeenCalled());

    accountId = 303;
    release([evidence()]);

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(readDestination).not.toHaveBeenCalled();
  });

  it("rejects deferred evidence after switch invalidation before any lookup", async () => {
    const { deps } = harness([evidence()]);
    let active = true;
    deps.destinationActive = vi.fn(async () => active);
    let release!: (records: ReturnType<typeof evidence>[]) => void;
    deps.loadEvidence = vi.fn(
      () =>
        new Promise<ReturnType<typeof evidence>[]>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.loadEvidence).toHaveBeenCalled());

    active = false;
    release([evidence()]);

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(deps.readDestination).not.toHaveBeenCalled();
  });

  it("stops later lookups when binding changes during an earlier lookup", async () => {
    const records = Array.from({ length: 26 }, (_, index) =>
      withBook(`book-${index}`, 901 + index),
    );
    const { deps } = harness(records);
    let binding = 101;
    deps.destinationActive = vi.fn(async (_accountId, deviceAccountId) => {
      return deviceAccountId === binding;
    });
    let release!: (value: Map<number, HardcoverRebuildDestinationResult>) => void;
    const readDestinations = vi.fn(
      () =>
        new Promise<Map<number, HardcoverRebuildDestinationResult>>((resolve) => {
          release = resolve;
        }),
    );
    deps.readDestinations = readDestinations;
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(readDestinations).toHaveBeenCalledTimes(1));

    binding = 202;
    release(new Map());

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(readDestinations).toHaveBeenCalledTimes(1);
  });

  it("stops later lookups when the identity epoch advances during an earlier lookup", async () => {
    const records = Array.from({ length: 26 }, (_, index) =>
      withBook(`book-${index}`, 911 + index),
    );
    const { deps } = harness(records);
    let epoch = 7;
    deps.identityEpoch = () => epoch;
    const readDestinations = vi.fn(async () => {
      epoch = 8;
      return new Map<number, HardcoverRebuildDestinationResult>();
    });
    deps.readDestinations = readDestinations;
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(readDestinations).toHaveBeenCalledTimes(1);
  });

  it("stops later lookups when the switch turns off during an earlier lookup", async () => {
    const records = Array.from({ length: 26 }, (_, index) =>
      withBook(`book-${index}`, 921 + index),
    );
    const { deps } = harness(records);
    let active = true;
    deps.destinationActive = vi.fn(async () => active);
    const readDestinations = vi.fn(async () => {
      active = false;
      return new Map<number, HardcoverRebuildDestinationResult>();
    });
    deps.readDestinations = readDestinations;
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(readDestinations).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed link ids even when the match id is valid", async () => {
    const records = [
      withBook("bad-link", 931, {
        link: { ...evidence().link, bookUid: "bad-link", remoteId: "not-an-id", status: null },
        match: {
          editionId: 11,
          facts: JSON.stringify({ hardcoverBookId: 931 }),
          updatedAt: NOW,
        },
        progressPercent: 60,
      }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(readDestination).not.toHaveBeenCalled();
    expect(preview.items[0]).toMatchObject({
      action: "exclude",
      proposedStatus: null,
      destination: "not-checked",
    });
    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({ kind: "invalid-evidence", bookUids: ["bad-link"] }),
    );
  });

  it("rejects malformed match ids even when the link id is valid", async () => {
    const records = [
      withBook("bad-match", 932, {
        link: { ...evidence().link, bookUid: "bad-match", remoteId: "932", status: null },
        match: {
          editionId: 11,
          facts: JSON.stringify({ hardcoverBookId: "932oops" }),
          updatedAt: NOW,
        },
        progressPercent: 60,
      }),
      withBook("bad-facts", 933, {
        link: { ...evidence().link, bookUid: "bad-facts", remoteId: "933", status: null },
        match: { editionId: 11, facts: "{not-json", updatedAt: NOW },
        progressPercent: 60,
      }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(readDestination).not.toHaveBeenCalled();
    expect(preview.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "exclude",
          proposedStatus: null,
          bookUids: ["bad-match"],
        }),
        expect.objectContaining({
          action: "exclude",
          proposedStatus: null,
          bookUids: ["bad-facts"],
        }),
      ]),
    );
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "invalid-evidence", bookUids: ["bad-match"] }),
        expect.objectContaining({ kind: "invalid-evidence", bookUids: ["bad-facts"] }),
      ]),
    );
  });

  it.each([
    ["status", { status: 42 }],
    ["userBookId", { userBookId: "not-an-id" }],
    ["removedOnSite", { removedOnSite: "true" }],
  ])("fails closed on a wrong-type cached %s field", async (_field, wrongField) => {
    const records = [
      withBook("wrong-type-destination", 941, {
        progressPercent: 60,
        cachedEntries: [
          {
            accountId: 202,
            userBook: JSON.stringify({
              hardcoverBookId: 941,
              status: "Paused",
              ...wrongField,
            }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    deps.readDestination = vi.fn(async () => []);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]).toMatchObject({
      action: "exclude",
      destination: "missing",
    });
    expect(preview.items[0]?.action).not.toBe("add-entry");
    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({
        kind: "invalid-evidence",
        hardcoverBookId: 941,
        sourceAccountId: 202,
      }),
    );
  });
});
