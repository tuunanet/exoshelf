import { describe, expect, it } from "vite-plus/test";

import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import { NOW, evidence, harness } from "./rebuildFixtures";

function record(
  bookUid: string,
  bookId: number,
  cachedEntries: Array<{ accountId: number; userBook: string }>,
  progressPercent: number | null,
) {
  return evidence({
    bookUid,
    bookId,
    progressPercent,
    progressUpdatedAt: progressPercent === null ? null : NOW,
    link: { ...evidence().link, bookUid, remoteId: String(bookId), status: null },
    match: {
      editionId: 11,
      facts: JSON.stringify({ hardcoverBookId: bookId }),
      updatedAt: NOW,
    },
    cachedEntries: cachedEntries.map((entry) => ({ ...entry, updatedAt: NOW })),
  });
}

describe("Hardcover rebuild cached-entry identity", () => {
  it("re-pointed cache cannot supply book B status or removal evidence", async () => {
    const records = [
      record(
        "old-status",
        101,
        [
          {
            accountId: 101,
            userBook: JSON.stringify({ hardcoverBookId: 999, status: "Paused" }),
          },
        ],
        null,
      ),
      record(
        "old-removal",
        102,
        [
          {
            accountId: 202,
            userBook: JSON.stringify({
              hardcoverBookId: 999,
              removedOnSite: true,
              userBookId: 9002,
            }),
          },
        ],
        60,
      ),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({ confirmedSourceAccountId: 101 });

    expect(preview.items.find((item) => item.hardcoverBookId === 101)).toMatchObject({
      action: "exclude",
      proposedStatus: null,
    });
    expect(preview.items.find((item) => item.hardcoverBookId === 102)).toMatchObject({
      action: "add-entry",
      proposedStatus: "Currently Reading",
    });
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "invalid-evidence",
          hardcoverBookId: 101,
          sourceAccountId: 101,
          message: expect.stringMatching(/different Hardcover book/i),
        }),
        expect.objectContaining({
          kind: "invalid-evidence",
          hardcoverBookId: 102,
          sourceAccountId: 202,
          message: expect.stringMatching(/different Hardcover book/i),
        }),
      ]),
    );
    expect(preview.exceptions).not.toContainEqual(
      expect.objectContaining({ kind: "deliberate-removal", hardcoverBookId: 102 }),
    );
  });

  it("accepts canonical want_to_read in rebuild cached-status normalization", async () => {
    const records = [
      record(
        "want-to-read",
        301,
        [
          {
            accountId: 101,
            userBook: JSON.stringify({
              hardcoverBookId: 301,
              status: "  want_to_read  ",
            }),
          },
        ],
        null,
      ),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({ confirmedSourceAccountId: 101 });

    expect(preview.items[0]).toMatchObject({
      action: "add-entry",
      proposedStatus: "Want to Read",
    });
  });

  it("does not treat unscoped link status as confirmable source evidence", async () => {
    const linked = record("link-only", 401, [], null);
    linked.link.status = "paused";
    const { deps } = harness([linked]);
    const planner = new HardcoverRebuildPlanner(deps);

    const unconfirmed = await planner.preview({});
    const confirmed = await planner.preview({ confirmedSourceAccountId: 101 });

    for (const preview of [unconfirmed, confirmed]) {
      expect(preview.items[0]).toMatchObject({ action: "exclude", proposedStatus: null });
      expect(preview.exceptions).toContainEqual(
        expect.objectContaining({
          kind: "source-unavailable",
          message: expect.stringMatching(/account provenance/i),
        }),
      );
      expect(preview.exceptions).not.toContainEqual(
        expect.objectContaining({ kind: "source-confirmation-required" }),
      );
    }
  });

  it("excludes legacy cache rows with visible identity exceptions", async () => {
    const records = [
      record(
        "legacy-status",
        201,
        [{ accountId: 101, userBook: JSON.stringify({ status: "Paused" }) }],
        null,
      ),
      record(
        "legacy-removal",
        202,
        [
          {
            accountId: 202,
            userBook: JSON.stringify({ removedOnSite: true, userBookId: 9002 }),
          },
        ],
        60,
      ),
    ];
    const { deps } = harness(records);
    const planner = new HardcoverRebuildPlanner(deps);

    const preview = await planner.preview({ confirmedSourceAccountId: 101 });

    expect(preview.items.find((item) => item.hardcoverBookId === 201)).toMatchObject({
      action: "exclude",
      proposedStatus: null,
    });
    expect(preview.items.find((item) => item.hardcoverBookId === 202)).toMatchObject({
      action: "exclude",
      destination: "missing",
    });
    expect(preview.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "invalid-evidence",
          hardcoverBookId: 201,
          message: expect.stringMatching(/cannot prove|identity|remote book/i),
        }),
        expect.objectContaining({
          kind: "invalid-evidence",
          hardcoverBookId: 202,
          message: expect.stringMatching(/cannot prove|identity|remote book/i),
        }),
      ]),
    );
  });
});
