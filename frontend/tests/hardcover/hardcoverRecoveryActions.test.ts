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

function harness() {
  const state = { status: statusOf() };
  const preview = vi.fn(
    async (_options?: {
      onlyBooks?: ReadonlySet<number>;
      confirmedSourceAccountId?: number;
    }): Promise<HardcoverRebuildPreview> => previewOf([]),
  );
  const apply = vi.fn(
    async (
      _previewId: string,
      _options: HardcoverRecoveryApplyOptions,
    ): Promise<HardcoverRebuildApplyResult> => resultOf(),
  );
  const deps: HardcoverRecoveryDeps = {
    readStatus: vi.fn(async () => state.status),
    recordConsent: vi.fn(async () => state.status),
    clearConsent: vi.fn(async () => state.status),
    loadDirtyReads: vi.fn(async () => ({})),
    saveDirtyReads: vi.fn(async () => undefined),
    preview,
    apply,
    setTimer: vi.fn(() => ({})),
    clearTimer: vi.fn(),
    emit: vi.fn<(update: HardcoverRecoveryRunState) => void>(),
    retryLadder: [100],
  };
  return { engine: new HardcoverRecoveryEngine(deps), deps, preview, apply };
}

describe("HardcoverRecoveryEngine per-item actions", () => {
  it("scopes a per-item preview and apply to that single book", async () => {
    const { engine, preview, apply } = harness();
    await engine.grant();
    await flush();
    preview.mockClear();
    apply.mockClear();

    await engine.retry(404);
    await flush();
    expect(preview).toHaveBeenCalledWith({ onlyBooks: new Set([404]) });
    expect(apply).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ onlyBooks: new Set([404]) }),
    );

    preview.mockClear();
    await engine.approve(303);
    await flush();
    expect(preview).toHaveBeenCalledWith({ onlyBooks: new Set([303]) });
  });

  it("confirms one source account and re-runs the preview with it", async () => {
    const { engine, preview } = harness();
    await engine.grant();
    await flush();
    preview.mockClear();

    await engine.confirmSource(101);
    await flush();
    expect(preview).toHaveBeenCalledWith({ confirmedSourceAccountId: 101 });
  });

  it("keeps other books' attention rows across a scoped retry", async () => {
    const exception = (
      hardcoverBookId: number,
      kind: "lookup-failed" | "pending-progress",
    ): HardcoverRebuildPreview["exceptions"][number] => ({
      kind,
      hardcoverBookId,
      bookUids: [`book-${hardcoverBookId}`],
      titles: [`Book ${hardcoverBookId}`],
      message: "Needs a check.",
      sourceAccountId: null,
    });
    const { engine, preview } = harness();
    preview.mockResolvedValue(
      previewOf([], [exception(303, "pending-progress"), exception(404, "lookup-failed")]),
    );
    await engine.grant();
    await flush();
    preview.mockResolvedValueOnce(previewOf([], [exception(303, "pending-progress")]));
    await engine.retry(303);
    await flush();
    expect((engine.runStatus() as HardcoverRecoveryRunState).attention).toEqual([
      expect.objectContaining({ hardcoverBookId: 404, kind: "lookup-failed" }),
      expect.objectContaining({ hardcoverBookId: 303, kind: "pending-progress" }),
    ]);
  });

  it("gives every uncertain attention kind an explicit per-item action", async () => {
    const itemFor = (hardcoverBookId: number, removable: boolean) =>
      itemOf({
        hardcoverBookId,
        titles: [`Book ${hardcoverBookId}`],
        action: "exclude",
        proposedStatus: removable ? "Currently Reading" : null,
        statusProposal: null,
      });
    const exception = (
      hardcoverBookId: number,
      kind: HardcoverRebuildPreview["exceptions"][number]["kind"],
      sourceAccountId: number | null = null,
    ): HardcoverRebuildPreview["exceptions"][number] => ({
      kind,
      hardcoverBookId,
      bookUids: [`book-${hardcoverBookId}`],
      titles: [`Book ${hardcoverBookId}`],
      message: "Needs attention.",
      sourceAccountId,
    });
    const { engine, preview } = harness();
    preview.mockResolvedValue(
      previewOf(
        [itemFor(303, true), itemFor(404, false), itemFor(405, false), itemFor(406, false)],
        [
          exception(303, "deliberate-removal"),
          exception(404, "lookup-failed"),
          exception(405, "source-confirmation-required", 101),
          exception(406, "ambiguous-evidence"),
          exception(407, "invalid-evidence"),
          exception(408, "source-unavailable"),
          exception(409, "pending-progress"),
        ],
      ),
    );
    await engine.grant();
    await flush();
    const attention = (engine.runStatus() as HardcoverRecoveryRunState).attention;
    const byBook = new Map(attention.map((issue) => [issue.hardcoverBookId, issue]));
    expect(byBook.get(303)).toMatchObject({ addable: true, checkable: false });
    expect(byBook.get(404)).toMatchObject({ addable: false, checkable: true });
    expect(byBook.get(405)).toMatchObject({
      sourceAccountId: 101,
      addable: false,
      checkable: false,
    });
    for (const bookId of [406, 407, 408, 409]) {
      expect(byBook.get(bookId)).toMatchObject({ addable: false, checkable: true });
    }
  });
});
