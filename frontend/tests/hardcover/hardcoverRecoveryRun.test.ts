import { describe, expect, it, vi } from "vite-plus/test";

import {
  HardcoverRecoveryEngine,
  type HardcoverRecoveryApplyOptions,
  type HardcoverRecoveryDeps,
} from "../../../electron/main/hardcoverRecovery";
import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "../../../electron/shared/hardcoverRebuild";
import type { HardcoverRecoveryRunState } from "../../../electron/shared/hardcoverRecoveryRun";
import type { HardcoverStatus } from "../../../electron/shared/hardcoverStatus";

const STAMP = "2026-01-01T00:00:00.000Z";
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function statusOf(overrides: Partial<HardcoverStatus> = {}): HardcoverStatus {
  return {
    enabled: true,
    signedIn: true,
    username: "elsewhere",
    error: null,
    accountId: 101,
    verifiedAccountId: 202,
    writeHold: "different_account",
    syncChoice: null,
    recoveryConsent: {
      deviceAccountId: 101,
      targetAccountId: 202,
      consentedAt: STAMP,
    },
    ...overrides,
  };
}

function itemOf(overrides: Partial<HardcoverRebuildItem> = {}): HardcoverRebuildItem {
  return {
    hardcoverBookId: 101,
    bookUids: ["a".repeat(32)],
    titles: ["First"],
    action: "add-entry",
    proposedStatus: "Currently Reading",
    destination: "missing",
    editionId: 11,
    destinationEditionId: null,
    localProgressPercent: 60,
    blankFields: [],
    preservedValues: [],
    readState: "not-checked",
    evidence: [],
    exclusionReason: null,
    statusProposal: { userBookId: null, statusId: 2 },
    positionProposal: null,
    positionSkipReason: null,
    datedReadIds: [],
    ...overrides,
  };
}

function previewOf(
  items: HardcoverRebuildItem[],
  exceptions: HardcoverRebuildPreview["exceptions"] = [],
): HardcoverRebuildPreview {
  return {
    previewId: "123e4567-e89b-42d3-a456-426614174000",
    destination: { accountId: 202, username: "Elsewhere" },
    identityEpoch: 7,
    items,
    exceptions,
    totals: {
      addEntry: items.filter((item) => item.action === "add-entry").length,
      fillBlankStatus: 0,
      preserved: 0,
      excluded: items.filter((item) => item.action === "exclude").length,
      exceptions: exceptions.length,
      positions: 0,
    },
    limitations: [],
  };
}

function resultOf(
  overrides: Partial<HardcoverRebuildApplyResult> = {},
): HardcoverRebuildApplyResult {
  return {
    completed: 0,
    skipped: 0,
    failed: 0,
    outcomes: [],
    retryAvailable: false,
    retryAfterMs: null,
    stopped: null,
    ...overrides,
  };
}

function harness(options: {
  preview: HardcoverRebuildPreview;
  apply: (
    previewId: string,
    applyOptions: HardcoverRecoveryApplyOptions,
  ) => Promise<HardcoverRebuildApplyResult>;
  status?: HardcoverStatus;
}) {
  const emit = vi.fn<(update: HardcoverRecoveryRunState) => void>();
  const state = { status: options.status ?? statusOf() };
  const timers = new Map<unknown, () => void>();
  const deps: HardcoverRecoveryDeps = {
    readStatus: vi.fn(async () => state.status),
    recordConsent: vi.fn(async () => state.status),
    clearConsent: vi.fn(async () => state.status),
    loadDirtyReads: vi.fn(async () => ({})),
    saveDirtyReads: vi.fn(async () => undefined),
    preview: vi.fn(async () => options.preview),
    apply: vi.fn(options.apply),
    setTimer: vi.fn((callback: () => void) => {
      const handle = {};
      timers.set(handle, callback);
      return handle;
    }),
    clearTimer: vi.fn((handle: unknown) => {
      timers.delete(handle);
    }),
    emit,
    retryLadder: [100],
  };
  const engine = new HardcoverRecoveryEngine(deps);
  return { engine, deps, emit, state, timers };
}

describe("HardcoverRecoveryEngine run state", () => {
  it("walks comparing, applying and done and keeps every change in the snapshot", async () => {
    const preview = previewOf([itemOf()]);
    const { engine, emit } = harness({
      preview,
      apply: async (_previewId, applyOptions) => {
        applyOptions.onItemChange?.({
          key: "101:entry",
          hardcoverBookId: 101,
          titles: ["First"],
          change: "entry",
          state: "active",
          reason: null,
        });
        applyOptions.onItemChange?.({
          key: "101:entry",
          hardcoverBookId: 101,
          titles: ["First"],
          change: "entry",
          state: "done",
          reason: "The entry was added to Hardcover.",
        });
        return resultOf({ completed: 1 });
      },
    });

    await engine.grant();
    await flush();

    expect(emit.mock.calls.map(([update]) => update.phase)).toEqual([
      "comparing",
      "applying",
      "applying",
      "applying",
      "done",
    ]);
    const state = engine.runStatus() as HardcoverRecoveryRunState;
    expect(state.phase).toBe("done");
    expect(state.items).toEqual([
      expect.objectContaining({
        key: "101:entry",
        state: "done",
        reason: "The entry was added to Hardcover.",
      }),
    ]);
    expect(state.totals).toMatchObject({ completed: 1, skipped: 0, failed: 0 });
    expect(state.stopped).toBeNull();
  });

  it("reattaches: the snapshot reads back a run in flight", async () => {
    const release: Array<() => void> = [];
    const { engine } = harness({
      preview: previewOf([itemOf()]),
      apply: (_previewId, applyOptions) =>
        new Promise((resolve) => {
          applyOptions.onItemChange?.({
            key: "101:entry",
            hardcoverBookId: 101,
            titles: ["First"],
            change: "entry",
            state: "active",
            reason: null,
          });
          release.push(() => resolve(resultOf({ completed: 1 })));
        }),
    });

    void engine.grant();
    await flush();

    const inFlight = engine.runStatus() as HardcoverRecoveryRunState;
    expect(inFlight.phase).toBe("applying");
    expect(inFlight.items).toEqual([
      expect.objectContaining({ key: "101:entry", state: "active" }),
    ]);

    for (const finish of release) finish();
    await flush();
    expect((engine.runStatus() as HardcoverRecoveryRunState).phase).toBe("done");
  });

  it("a stopped run says stopped, never finished", async () => {
    const { engine } = harness({
      preview: previewOf([itemOf()]),
      apply: async () =>
        resultOf({ skipped: 1, retryAvailable: true, stopped: "Your Hardcover account changed." }),
    });

    await engine.grant();
    await flush();

    const state = engine.runStatus() as HardcoverRecoveryRunState;
    expect(state.phase).toBe("stopped");
    expect(state.stopped).toBe("Your Hardcover account changed.");
  });

  it("a sign-out while a run waits to retry stops it visibly", async () => {
    const { engine, state, timers } = harness({
      preview: previewOf([itemOf()]),
      apply: async () =>
        resultOf({
          failed: 1,
          retryAvailable: true,
          outcomes: [
            {
              hardcoverBookId: 101,
              titles: ["First"],
              change: "entry",
              outcome: "failed",
              reason: "Hardcover couldn’t add the entry.",
            },
          ],
        }),
    });

    await engine.grant();
    await flush();
    expect((engine.runStatus() as HardcoverRecoveryRunState).phase).toBe("retrying");
    expect(timers.size).toBe(1);

    state.status = statusOf({ signedIn: false, verifiedAccountId: null, writeHold: "unbound" });
    engine.handleEvent("hardcover-settings-changed");
    await flush();

    const stopped = engine.runStatus() as HardcoverRecoveryRunState;
    expect(stopped.phase).toBe("stopped");
    expect(stopped.stopped).not.toBeNull();
    expect(timers.size).toBe(0);
  });

  it("revoke stops the run visibly and cancels its retries", async () => {
    const { engine, timers } = harness({
      preview: previewOf([itemOf()]),
      apply: async () =>
        resultOf({
          failed: 1,
          retryAvailable: true,
          outcomes: [
            {
              hardcoverBookId: 101,
              titles: ["First"],
              change: "entry",
              outcome: "failed",
              reason: "Hardcover couldn’t add the entry.",
            },
          ],
        }),
    });

    await engine.grant();
    await flush();
    expect(timers.size).toBe(1);

    await engine.revoke();
    await flush();

    const state = engine.runStatus() as HardcoverRecoveryRunState;
    expect(state.phase).toBe("stopped");
    expect(state.stopped).toBe("Recovery consent was revoked.");
    expect(timers.size).toBe(0);
  });

  it("flags deliberate removals as addable and failed checks as checkable", async () => {
    const removal = itemOf({
      hardcoverBookId: 303,
      titles: ["Third"],
      action: "exclude",
      destination: "missing",
      statusProposal: null,
      exclusionReason: "You may have removed this book from Hardcover on purpose.",
    });
    const preview = previewOf(
      [removal],
      [
        {
          kind: "deliberate-removal",
          hardcoverBookId: 303,
          bookUids: removal.bookUids,
          titles: ["Third"],
          message: "You may have removed this book from Hardcover on purpose.",
          sourceAccountId: null,
        },
        {
          kind: "lookup-failed",
          hardcoverBookId: 404,
          bookUids: ["d".repeat(32)],
          titles: ["Fourth"],
          message: "Couldn’t check this book on Hardcover. Try comparing again later.",
          sourceAccountId: null,
        },
      ],
    );
    const { engine } = harness({ preview, apply: async () => resultOf() });

    await engine.grant();
    await flush();

    expect((engine.runStatus() as HardcoverRecoveryRunState).attention).toEqual([
      expect.objectContaining({
        hardcoverBookId: 303,
        kind: "deliberate-removal",
        addable: true,
        checkable: false,
      }),
      expect.objectContaining({
        hardcoverBookId: 404,
        kind: "lookup-failed",
        addable: false,
        checkable: true,
      }),
    ]);
  });

  it("never marks a failed lookup as addable even with a status proposal", async () => {
    const failed = itemOf({
      hardcoverBookId: 404,
      titles: ["Fourth"],
      action: "exclude",
      destination: "lookup-failed",
      proposedStatus: "Currently Reading",
      statusProposal: null,
      exclusionReason: "Hardcover didn’t return a result we could use.",
    });
    const preview = previewOf(
      [failed],
      [
        {
          kind: "lookup-failed",
          hardcoverBookId: 404,
          bookUids: failed.bookUids,
          titles: ["Fourth"],
          message: "Couldn’t check this book on Hardcover. Try comparing again later.",
          sourceAccountId: null,
        },
      ],
    );
    const { engine } = harness({ preview, apply: async () => resultOf() });

    await engine.grant();
    await flush();

    const attention = (engine.runStatus() as HardcoverRecoveryRunState).attention;
    expect(attention).toEqual([
      expect.objectContaining({ hardcoverBookId: 404, addable: false, checkable: true }),
    ]);
  });

  it("drops an approved attention row once its entry is added", async () => {
    const removal = itemOf({
      hardcoverBookId: 303,
      titles: ["Third"],
      action: "exclude",
      destination: "missing",
      statusProposal: null,
      exclusionReason: "You may have removed this book from Hardcover on purpose.",
    });
    const preview = previewOf(
      [removal],
      [
        {
          kind: "deliberate-removal",
          hardcoverBookId: 303,
          bookUids: removal.bookUids,
          titles: ["Third"],
          message: "You may have removed this book from Hardcover on purpose.",
          sourceAccountId: null,
        },
      ],
    );
    let calls = 0;
    const { engine } = harness({
      preview,
      apply: async (_previewId, applyOptions) => {
        calls += 1;
        if (calls === 1) return resultOf();
        applyOptions.onItemChange?.({
          key: "303:entry",
          hardcoverBookId: 303,
          titles: ["Third"],
          change: "entry",
          state: "done",
          reason: "The entry was added to Hardcover.",
        });
        return resultOf({
          completed: 1,
          outcomes: [
            {
              hardcoverBookId: 303,
              titles: ["Third"],
              change: "entry",
              outcome: "completed",
              reason: "The entry was added to Hardcover.",
            },
          ],
        });
      },
    });

    await engine.grant();
    await flush();
    expect((engine.runStatus() as HardcoverRecoveryRunState).attention).toHaveLength(1);

    await engine.approve(303);
    await flush();
    const state = engine.runStatus() as HardcoverRecoveryRunState;
    expect(state.attention).toEqual([]);
    expect(state.items).toEqual([expect.objectContaining({ key: "303:entry", state: "done" })]);
  });

  it("approves one named book and retries one named check", async () => {
    const { engine, deps } = harness({ preview: previewOf([]), apply: async () => resultOf() });
    await engine.grant();
    await flush();

    await engine.approve(303);
    await flush();
    expect(deps.apply).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        onlyBooks: new Set([303]),
        approvedBooks: new Set([303]),
      }),
    );

    await engine.retry(404);
    await flush();
    expect(deps.apply).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        onlyBooks: new Set([404]),
      }),
    );
    const lastOptions = (deps.apply as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1] as {
      approvedBooks?: ReadonlySet<number>;
    };
    expect(lastOptions.approvedBooks).toBeUndefined();
  });
});
