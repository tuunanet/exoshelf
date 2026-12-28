import { describe, expect, it, vi } from "vite-plus/test";

import {
  HardcoverRecoveryEngine,
  type HardcoverRecoveryApplyOptions,
  type HardcoverRecoveryDeps,
} from "../../../electron/main/hardcoverRecovery";
import type {
  HardcoverRebuildApplyOutcome,
  HardcoverRebuildApplyResult,
  HardcoverRebuildPreview,
} from "../../../electron/shared/hardcoverRebuild";
import type {
  HardcoverRecoveryConsent,
  HardcoverStatus,
} from "../../../electron/shared/hardcoverStatus";

const STAMP = "2026-01-01T00:00:00.000Z";
const CONSENT: HardcoverRecoveryConsent = {
  deviceAccountId: 101,
  targetAccountId: 202,
  consentedAt: STAMP,
};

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
    recoveryConsent: CONSENT,
    ...overrides,
  };
}

function failedOutcome(hardcoverBookId: number): HardcoverRebuildApplyOutcome {
  return {
    hardcoverBookId,
    titles: ["Title"],
    change: "entry",
    outcome: "failed",
    reason: "Hardcover couldn’t add the entry.",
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
  const timers: Array<{ callback: () => void; delay: number }> = [];
  const readStatus = vi.fn((): Promise<HardcoverStatus> => Promise.resolve(state.status));
  const recordConsent = vi.fn((): Promise<HardcoverStatus> => {
    state.status = statusOf({ recoveryConsent: CONSENT });
    return Promise.resolve(state.status);
  });
  const clearConsent = vi.fn((): Promise<HardcoverStatus> => {
    state.status = statusOf({ recoveryConsent: null });
    return Promise.resolve(state.status);
  });
  const loadDirtyReads = vi.fn((_accountId: number): Promise<Record<number, number[]>> =>
    Promise.resolve({}),
  );
  const saveDirtyReads = vi.fn((_accountId: number, _reads: Record<number, number[]>) =>
    Promise.resolve(),
  );
  const preview = vi.fn(
    (): Promise<HardcoverRebuildPreview> =>
      Promise.resolve({
        previewId: "p1",
        items: [],
        exceptions: [],
      }) as unknown as Promise<HardcoverRebuildPreview>,
  );
  const apply = vi.fn(
    (
      _previewId: string,
      _options: HardcoverRecoveryApplyOptions,
    ): Promise<HardcoverRebuildApplyResult> => Promise.resolve(resultOf()),
  );
  const setTimer = vi.fn((callback: () => void, delayMs: number) => {
    timers.push({ callback, delay: delayMs });
    return timers.length;
  });
  const clearTimer = vi.fn((_handle: unknown) => {});
  const deps: HardcoverRecoveryDeps = {
    readStatus,
    recordConsent,
    clearConsent,
    loadDirtyReads,
    saveDirtyReads,
    preview,
    apply,
    setTimer,
    clearTimer,
    emit: vi.fn(),
    retryLadder: [100, 200],
  };
  return {
    engine: new HardcoverRecoveryEngine(deps),
    deps,
    timers,
    state,
    readStatus,
    clearConsent,
    loadDirtyReads,
    saveDirtyReads,
    preview,
    apply,
    clearTimer,
  };
}

describe("Hardcover recovery engine", () => {
  it("grant records the pair's consent and applies the safe subset hands-off", async () => {
    const { engine, apply, preview, readStatus } = harness();
    const status = await engine.grant();
    expect(status.recoveryConsent).toMatchObject({ deviceAccountId: 101, targetAccountId: 202 });
    await flush();

    expect(readStatus).toHaveBeenCalled();
    expect(preview).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]?.[0]).toBe("p1");
    const options = apply.mock.calls[0]?.[1];
    expect(options?.dirtyReads).toBeInstanceOf(Map);
    expect(typeof options?.guard).toBe("function");
    await expect(engine.readConsent()).resolves.toEqual(CONSENT);
  });

  it("retries only the failed books after a 429 delay without consuming an attempt", async () => {
    const { engine, timers, apply } = harness();
    apply
      .mockResolvedValueOnce(
        resultOf({
          failed: 1,
          retryAvailable: true,
          outcomes: [failedOutcome(55)],
          retryAfterMs: 1234,
        }),
      )
      .mockResolvedValueOnce(resultOf({ completed: 1 }));
    await engine.grant();
    await flush();

    expect(timers.map(({ delay }) => delay)).toEqual([1234]);
    timers[0]?.callback();
    await flush();

    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]?.[1].onlyBooks).toEqual(new Set([55]));
    // The clean pass ends the chain and the 429 wait did not advance the ladder.
    expect(timers).toHaveLength(1);
  });

  it("walks the backoff ladder for failures without a server delay", async () => {
    const { engine, timers, apply } = harness();
    apply.mockResolvedValue(
      resultOf({ failed: 1, retryAvailable: true, outcomes: [failedOutcome(55)] }),
    );
    await engine.grant();
    await flush();
    expect(timers.map(({ delay }) => delay)).toEqual([100]);
    timers[0]?.callback();
    await flush();
    expect(timers.map(({ delay }) => delay)).toEqual([100, 200]);
  });

  it("revoke stops the run and prevents any further apply", async () => {
    const { engine, deps, timers, apply, preview, clearConsent } = harness();
    apply.mockResolvedValue(
      resultOf({ failed: 1, retryAvailable: true, outcomes: [failedOutcome(55)] }),
    );
    await engine.grant();
    await flush();
    expect(timers).toHaveLength(1);

    const status = await engine.revoke();
    expect(status.recoveryConsent).toBeNull();
    expect(clearConsent).toHaveBeenCalledOnce();
    expect(deps.clearTimer).toHaveBeenCalled();

    // A stale retry callback and a later resume both find no live consent.
    timers[0]?.callback();
    await flush();
    await engine.start();
    engine.handleEvent("hardcover-settings-changed");
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("sign-out, account change and switch-off never start or keep a run", async () => {
    const dead: Array<Partial<HardcoverStatus>> = [
      { signedIn: false },
      { verifiedAccountId: 203 },
      { accountId: 999 },
      { enabled: false },
      { recoveryConsent: null },
      { recoveryConsent: { ...CONSENT, targetAccountId: 203 } },
    ];
    for (const overrides of dead) {
      const { engine, timers, apply, preview, clearTimer, readStatus } = harness();
      apply.mockResolvedValue(
        resultOf({ failed: 1, retryAvailable: true, outcomes: [failedOutcome(55)] }),
      );
      await engine.grant();
      await flush();
      expect(apply).toHaveBeenCalledTimes(1);
      expect(timers).toHaveLength(1);

      // The live state dies mid-run: the pending retry goes and no pass starts.
      preview.mockClear();
      apply.mockClear();
      clearTimer.mockClear();
      readStatus.mockResolvedValue(statusOf(overrides));
      engine.handleEvent("hardcover-settings-changed");
      await flush();
      expect(clearTimer).toHaveBeenCalled();
      expect(preview).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    }
  });

  it("resume runs only while the consent record matches the live pair", async () => {
    const live = harness();
    await live.engine.start();
    await flush();
    expect(live.apply).toHaveBeenCalledOnce();

    const mismatch = harness();
    mismatch.state.status = statusOf({ verifiedAccountId: 203 });
    await mismatch.engine.start();
    await flush();
    expect(mismatch.preview).not.toHaveBeenCalled();

    const off = harness();
    off.state.status = statusOf({ enabled: false });
    await off.engine.start();
    await flush();
    expect(off.preview).not.toHaveBeenCalled();
    expect(off.apply).not.toHaveBeenCalled();
  });

  it("a settings change during a pass re-runs once the pass settles", async () => {
    const { engine, apply, preview } = harness();
    let fired = false;
    apply.mockImplementation(() => {
      if (!fired) {
        fired = true;
        engine.handleEvent("hardcover-settings-changed");
      }
      return Promise.resolve(resultOf());
    });
    await engine.grant();
    await flush();
    await flush();

    // The change killed this pass's plan; the queued kick re-runs it and the
    // readback dedupe keeps the finished writes single.
    expect(preview).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("hands the run the loaded write-then-clear debt and persists changes", async () => {
    const { engine, apply, loadDirtyReads, saveDirtyReads } = harness();
    loadDirtyReads.mockResolvedValue({ 55: [11] });
    apply.mockImplementation((_previewId, options) => {
      expect(options.dirtyReads.get(55)).toEqual([11]);
      options.dirtyReads.set(66, [12]);
      return Promise.resolve(resultOf());
    });
    await engine.grant();
    await flush();

    expect(loadDirtyReads).toHaveBeenCalledWith(202);
    expect(saveDirtyReads).toHaveBeenCalledWith(202, { 55: [11], 66: [12] });
  });
});
