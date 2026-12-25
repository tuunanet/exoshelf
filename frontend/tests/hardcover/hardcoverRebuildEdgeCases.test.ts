import { describe, expect, it, vi } from "vitest";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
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

describe("HardcoverRebuildPlanner edge cases", () => {
  it("distinguishes a blank read position from no read", async () => {
    const { deps } = harness([withBook("blank-read", 801)]);
    deps.readDestination = vi.fn(async (bookId: number) => [
      {
        bookId,
        id: 5001,
        status: null,
        rating: null,
        editionId: null,
        reads: [
          {
            id: 7001,
            progress: null,
            progressPages: null,
            editionId: null,
            startedAt: null,
            finishedAt: null,
          },
        ],
      },
    ]);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]).toMatchObject({
      action: "fill-blank-status",
      readState: "blank-position",
    });
    expect(preview.items[0]?.blankFields).toContain("position");
  });

  it("allows a confirmed same-account cache without blending destination reads", async () => {
    const records = [
      withBook("same-account", 802, {
        progressPercent: null,
        progressUpdatedAt: null,
        cachedEntries: [
          {
            accountId: 202,
            userBook: JSON.stringify({ hardcoverBookId: 802, status: "Paused" }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    deps.verifyDestination = vi.fn(async () => ({
      accountId: 202,
      username: "Elsewhere",
      deviceAccountId: 202,
    }));
    const planner = new HardcoverRebuildPlanner(deps);

    const unconfirmed = await planner.preview({});
    expect(unconfirmed.exceptions).toContainEqual(
      expect.objectContaining({ kind: "source-confirmation-required", sourceAccountId: 202 }),
    );

    const confirmed = await planner.preview({ confirmedSourceAccountId: 202 });
    expect(confirmed.items[0]).toMatchObject({
      action: "add-entry",
      proposedStatus: "Paused",
      destination: "missing",
    });
  });

  it("offers safe confirmation for conflicts and honors the confirmed source", async () => {
    const records = [
      withBook("multiple-accounts", 803, {
        progressPercent: null,
        progressUpdatedAt: null,
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({ hardcoverBookId: 803, status: "Paused" }),
            updatedAt: NOW,
          },
          {
            accountId: 303,
            userBook: JSON.stringify({ hardcoverBookId: 803, status: "Read" }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const unconfirmed = await planner.preview({});

    expect(unconfirmed.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 803 }),
        expect.objectContaining({ kind: "source-confirmation-required", sourceAccountId: 101 }),
        expect.objectContaining({ kind: "source-unavailable", sourceAccountId: 303 }),
      ]),
    );
    expect(unconfirmed.items[0]?.action).toBe("exclude");

    const confirmed = await planner.preview({ confirmedSourceAccountId: 101 });
    expect(confirmed.items[0]).toMatchObject({ action: "add-entry", proposedStatus: "Paused" });
    expect(confirmed.exceptions).toContainEqual(
      expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 803 }),
    );
    expect(confirmed.exceptions).not.toContainEqual(
      expect.objectContaining({ message: expect.stringMatching(/no source was selected/i) }),
    );
    await expect(planner.preview({ confirmedSourceAccountId: 303 })).rejects.toThrow(/source/i);
  });

  it("reports conflicting edition-linked identities without merging them", async () => {
    const records = [
      withBook("edition-a", 804, { editionLinkBookUids: ["edition-b"] }),
      withBook("edition-b", 805, { editionLinkBookUids: ["edition-a"], bookId: 2 }),
    ];
    const { deps, readDestination } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(readDestination).not.toHaveBeenCalled();
    expect(preview.items.map((item) => item.action)).toEqual(["exclude", "exclude"]);
    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({
        kind: "ambiguous-evidence",
        bookUids: ["edition-a"],
        message: expect.stringContaining("different Hardcover books"),
      }),
    );
    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({
        kind: "ambiguous-evidence",
        bookUids: ["edition-b"],
        message: expect.stringContaining("different Hardcover books"),
      }),
    );
  });

  it("does not store an in-flight preview after the switch turns off", async () => {
    const { deps } = harness([evidence()]);
    let active = true;
    deps.destinationActive = vi.fn(async () => active);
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
    const rejection = expect(pending).rejects.toThrow(/account|switch/i);
    active = false;
    planner.invalidate();
    release?.([]);

    await rejection;
    expect(planner.cancel("preview-1")).toBe("missing");
  });

  it("drops a stale stored preview but reports that it was not current", async () => {
    const { deps } = harness([evidence()]);
    let epoch = 7;
    let accountId = 202;
    deps.identityEpoch = () => epoch;
    deps.verifiedAccountId = () => accountId;
    const planner = new HardcoverRebuildPlanner(deps);
    const preview = await planner.preview({});

    epoch = 8;
    accountId = 303;

    expect(planner.cancel(preview.previewId)).toBe("stale");
    expect(planner.cancel(preview.previewId)).toBe("missing");
  });

  it("does not store a delayed lookup after binding-only invalidation", async () => {
    const { deps } = harness([evidence()]);
    let release!: (value: []) => void;
    deps.readDestination = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.readDestination).toHaveBeenCalled());

    planner.invalidate();
    release([]);

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(planner.cancel("preview-1")).toBe("missing");
  });

  it("rejects a delayed lookup when only the device binding changes", async () => {
    const { deps } = harness([evidence()]);
    let binding = 101;
    deps.destinationActive = vi.fn(async (_accountId, deviceAccountId) => {
      return deviceAccountId === binding;
    });
    let release!: (value: []) => void;
    deps.readDestination = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.readDestination).toHaveBeenCalled());

    binding = 202;
    release([]);

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(planner.cancel("preview-1")).toBe("missing");
  });

  it("does not continue a preview whose delayed identity response was invalidated", async () => {
    const { deps } = harness([evidence()]);
    let release!: (value: { accountId: number; username: string; deviceAccountId: number }) => void;
    deps.verifyDestination = vi.fn(
      () =>
        new Promise<{
          accountId: number;
          username: string;
          deviceAccountId: number;
        }>((resolve) => {
          release = resolve;
        }),
    );
    const planner = new HardcoverRebuildPlanner(deps);
    const pending = planner.preview({});
    await vi.waitFor(() => expect(deps.verifyDestination).toHaveBeenCalled());

    planner.invalidate();
    release({ accountId: 202, username: "Elsewhere", deviceAccountId: 101 });

    await expect(pending).rejects.toThrow(/account changed/i);
    expect(planner.cancel("preview-1")).toBe("missing");
  });

  it("keeps a different destination account's cache out of source evidence", async () => {
    const records = [
      withBook("destination-cache", 806, {
        cachedEntries: [
          {
            accountId: 202,
            userBook: JSON.stringify({ hardcoverBookId: 806, status: "Did Not Finish" }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]?.action).toBe("add-entry");
    expect(preview.items[0]?.evidence.join(" ")).not.toContain("account #202");
    expect(preview.exceptions).not.toContainEqual(
      expect.objectContaining({
        kind: expect.stringMatching(/source-confirmation-required|ambiguous-evidence/),
      }),
    );
  });

  it("offers each source when cached accounts agree on one status", async () => {
    const records = [
      withBook("compatible-accounts", 807, {
        progressPercent: null,
        progressUpdatedAt: null,
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({ hardcoverBookId: 807, status: "Paused" }),
            updatedAt: NOW,
          },
          {
            accountId: 303,
            userBook: JSON.stringify({ hardcoverBookId: 807, status: "paused" }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    deps.verifyDestination = vi.fn(async () => ({
      accountId: 202,
      username: "Elsewhere",
      deviceAccountId: 303,
    }));
    const planner = new HardcoverRebuildPlanner(deps);

    const unconfirmed = await planner.preview({});
    const confirmations = unconfirmed.exceptions.filter(
      (exception) => exception.kind === "source-confirmation-required",
    );
    expect(confirmations.map((exception) => exception.sourceAccountId)).toEqual([303]);
    expect(unconfirmed.exceptions).toContainEqual(
      expect.objectContaining({ kind: "source-unavailable", sourceAccountId: 101 }),
    );
    expect(unconfirmed.exceptions).not.toContainEqual(
      expect.objectContaining({ kind: "ambiguous-evidence" }),
    );

    const confirmed = await planner.preview({ confirmedSourceAccountId: 303 });
    expect(confirmed.items[0]).toMatchObject({ action: "add-entry", proposedStatus: "Paused" });
  });

  it("reports a confirmed source with no usable cached status", async () => {
    const records = [
      withBook("unusable-cache", 808, {
        progressPercent: null,
        progressUpdatedAt: null,
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({
              hardcoverBookId: 808,
              status: "Not a supported status",
            }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({ confirmedSourceAccountId: 101 });

    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({ kind: "invalid-evidence", sourceAccountId: 101 }),
    );
    expect(preview.items[0]?.exclusionReason).toMatch(/no usable status/i);
    expect(preview.items[0]?.exclusionReason).not.toMatch(/needs source confirmation/i);
  });

  it("keeps conflicting cached accounts visible when local progress supplies intent", async () => {
    const records = [
      withBook("conflict-with-progress", 810, {
        cachedEntries: [
          {
            accountId: 101,
            userBook: JSON.stringify({ hardcoverBookId: 810, status: "Paused" }),
            updatedAt: NOW,
          },
          {
            accountId: 303,
            userBook: JSON.stringify({ hardcoverBookId: 810, status: "Read" }),
            updatedAt: NOW,
          },
        ],
      }),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]).toMatchObject({
      action: "add-entry",
      proposedStatus: "Currently Reading",
    });
    expect(preview.exceptions).toContainEqual(
      expect.objectContaining({ kind: "ambiguous-evidence", hardcoverBookId: 810 }),
    );
  });

  it("reports blank positions alongside populated reads", async () => {
    const { deps } = harness([withBook("mixed-reads", 809)]);
    deps.readDestination = vi.fn(async (bookId: number) => [
      {
        bookId,
        id: 5001,
        status: "Read",
        rating: null,
        editionId: null,
        reads: [
          {
            id: 7001,
            progress: 0,
            progressPages: 0,
            editionId: null,
            startedAt: null,
            finishedAt: null,
          },
          {
            id: 7002,
            progress: null,
            progressPages: null,
            editionId: null,
            startedAt: null,
            finishedAt: null,
          },
        ],
      },
    ]);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({});

    expect(preview.items[0]).toMatchObject({ action: "preserve", readState: "multiple-reads" });
    expect(preview.items[0]?.blankFields).toContain("position");
    expect(preview.items[0]?.preservedValues.join(" ")).toContain("0 pages");
  });
});
