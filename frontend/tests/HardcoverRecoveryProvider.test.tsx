import { beforeEach, describe, expect, it } from "vite-plus/test";
import { act, render, waitFor } from "@testing-library/react";

import { AppStateProvider } from "@/state/AppStateProvider";
import { useAppState } from "@/state/appState";
import { HardcoverContext, type HardcoverContextValue } from "@/state/hardcoverState";
import { HardcoverRecoveryProvider } from "@/state/HardcoverRecoveryProvider";
import {
  useHardcoverRecovery,
  type HardcoverRecoveryContextValue,
} from "@/state/hardcoverRecoveryState";
import type { HardcoverRecoveryRunState } from "@/lib/bridge";
import type { HardcoverStatus } from "@/lib/bridge";
import { makeHardcoverStatus } from "./factories";
import {
  emitBridgeEvent,
  hardcoverRecoveryApproveMock,
  hardcoverRecoveryConfirmSourceMock,
  hardcoverRecoveryConsentGrantMock,
  hardcoverRecoveryRunMock,
  hardcoverRecoveryRetryMock,
  installExoShelfMock,
} from "./mocks/bridge";

function runState(overrides: Partial<HardcoverRecoveryRunState> = {}): HardcoverRecoveryRunState {
  return {
    runId: 1,
    seq: 1,
    phase: "comparing",
    items: [],
    attention: [],
    totals: null,
    stopped: null,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

function Probe({ onRun }: { onRun: (run: HardcoverRecoveryContextValue) => void }) {
  onRun(useHardcoverRecovery() as HardcoverRecoveryContextValue);
  return <p>probe</p>;
}

function StatusProbe({
  onState,
}: {
  onState: (state: { open: boolean; section: string }) => void;
}) {
  const state = useAppState();
  onState({ open: state.settingsOpen, section: state.settingsSection });
  return null;
}

function harness(
  status: HardcoverStatus,
  onRun: (run: HardcoverRecoveryContextValue) => void,
  onAppState?: (state: { open: boolean; section: string }) => void,
  setStatusOverride?: (next: HardcoverStatus) => void,
): { rerender: (status: HardcoverStatus) => void } {
  let saved: HardcoverStatus | null = status;
  const setStatus =
    setStatusOverride ??
    ((next: HardcoverStatus) => {
      saved = next;
    });

  function Wrapper({ status: next }: { status?: HardcoverStatus }) {
    if (next) saved = next;
    const context: HardcoverContextValue = {
      status: saved,
      setStatus,
      refresh: async () => undefined,
    };
    return (
      <AppStateProvider>
        <HardcoverContext.Provider value={context}>
          <HardcoverRecoveryProvider>
            <Probe onRun={onRun} />
            {onAppState ? <StatusProbe onState={onAppState} /> : null}
          </HardcoverRecoveryProvider>
        </HardcoverContext.Provider>
      </AppStateProvider>
    );
  }
  const view = render(<Wrapper />);
  return {
    rerender(next: HardcoverStatus) {
      view.rerender(<Wrapper status={next} />);
    },
  };
}

describe("HardcoverRecoveryProvider", () => {
  let run: HardcoverRecoveryContextValue | null = null;
  let appState: { open: boolean; section: string } | null = null;

  beforeEach(() => {
    installExoShelfMock();
    hardcoverRecoveryRunMock.mockResolvedValue(null);
    run = null;
    appState = null;
  });

  it("merges event rows into the snapshot and tracks the live run", async () => {
    const { rerender } = harness(makeHardcoverStatus(), (value) => {
      run = value;
    });
    await waitFor(() => expect(run).not.toBeNull());
    expect(run?.run).toBeNull();

    act(() =>
      emitBridgeEvent(
        "hardcover-recovery-run",
        runState({
          seq: 1,
          phase: "applying",
          items: [
            {
              key: "5:entry",
              hardcoverBookId: 5,
              titles: ["Dune"],
              change: "entry",
              state: "active",
              reason: null,
            },
          ],
          totals: { completed: 0, skipped: 0, failed: 0, retryAfterMs: null },
        }),
      ),
    );
    expect(run?.run?.items).toHaveLength(1);
    expect(run?.running).toBe(true);

    act(() =>
      emitBridgeEvent(
        "hardcover-recovery-run",
        runState({
          seq: 2,
          phase: "retrying",
          items: [
            {
              key: "5:entry",
              hardcoverBookId: 5,
              titles: ["Dune"],
              change: "entry",
              state: "done",
              reason: null,
            },
          ],
          totals: { completed: 1, skipped: 0, failed: 0, retryAfterMs: null },
        }),
      ),
    );
    expect(run?.run?.items).toEqual([
      {
        key: "5:entry",
        hardcoverBookId: 5,
        titles: ["Dune"],
        change: "entry",
        state: "done",
        reason: null,
      },
    ]);
    expect(run?.run?.phase).toBe("retrying");
    expect(run?.running).toBe(true);

    act(() =>
      emitBridgeEvent(
        "hardcover-recovery-run",
        runState({
          seq: 3,
          phase: "done",
          totals: { completed: 1, skipped: 0, failed: 0, retryAfterMs: null },
        }),
      ),
    );
    expect(run?.running).toBe(false);

    rerender(makeHardcoverStatus());
  });

  it("drops stale events and keeps the newest snapshot", async () => {
    hardcoverRecoveryRunMock.mockResolvedValue(runState({ seq: 5, phase: "applying" }));
    harness(makeHardcoverStatus(), (value) => {
      run = value;
    });
    await waitFor(() => expect(run?.run?.seq).toBe(5));
    act(() => emitBridgeEvent("hardcover-recovery-run", runState({ seq: 2, phase: "comparing" })));
    expect(run?.run?.seq).toBe(5);
    act(() => emitBridgeEvent("hardcover-recovery-run", runState({ seq: 6, phase: "done" })));
    expect(run?.run?.seq).toBe(6);
  });

  it("keeps a newer event when the initial snapshot resolves late", async () => {
    let resolveSnapshot: (state: HardcoverRecoveryRunState | null) => void = () => undefined;
    hardcoverRecoveryRunMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSnapshot = resolve;
      }),
    );
    harness(makeHardcoverStatus(), (value) => {
      run = value;
    });
    await waitFor(() => expect(hardcoverRecoveryRunMock).toHaveBeenCalled());
    act(() =>
      emitBridgeEvent(
        "hardcover-recovery-run",
        runState({
          seq: 5,
          phase: "applying",
          items: [
            {
              key: "5:entry",
              hardcoverBookId: 5,
              titles: ["Dune"],
              change: "entry",
              state: "active",
              reason: null,
            },
          ],
          totals: { completed: 0, skipped: 0, failed: 0, retryAfterMs: null },
        }),
      ),
    );
    expect(run?.run?.seq).toBe(5);
    act(() => resolveSnapshot(runState({ seq: 4, phase: "comparing" })));
    await waitFor(() => expect(run?.run?.seq).toBe(5));
    expect(run?.run?.items).toHaveLength(1);
  });

  it("routes approvals and retries through the bridge", async () => {
    harness(makeHardcoverStatus(), (value) => {
      run = value;
    });
    await waitFor(() => expect(run).not.toBeNull());
    await run!.approve(9);
    expect(hardcoverRecoveryApproveMock).toHaveBeenCalledWith({ hardcoverBookId: 9 });
    await run!.retry();
    expect(hardcoverRecoveryRetryMock).toHaveBeenCalledWith(undefined);
    await run!.retry(3);
    expect(hardcoverRecoveryRetryMock).toHaveBeenCalledWith({ hardcoverBookId: 3 });
    await run!.confirmSource(101);
    expect(hardcoverRecoveryConfirmSourceMock).toHaveBeenCalledWith({ sourceAccountId: 101 });
  });

  it("grants and revokes the recovery consent and adopts the returned status", async () => {
    const updates: HardcoverStatus[] = [];
    const granted = makeHardcoverStatus({
      enabled: true,
      signedIn: true,
      verifiedAccountId: 202,
      accountId: 101,
      recoveryConsent: { deviceAccountId: 101, targetAccountId: 202, consentedAt: "now" },
    });
    hardcoverRecoveryConsentGrantMock.mockResolvedValue(granted);
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
      (value) => {
        run = value;
      },
      undefined,
      (next) => updates.push(next),
    );
    await waitFor(() => expect(run).not.toBeNull());
    await run!.grant();
    expect(hardcoverRecoveryConsentGrantMock).toHaveBeenCalled();
    expect(updates).toEqual([granted]);
  });

  it("fires the auto-trigger once per pair on an in-session switch and lands on settings", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
      (value) => {
        run = value;
      },
      (state) => {
        appState = state;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    const switched = makeHardcoverStatus({
      enabled: true,
      signedIn: true,
      verifiedAccountId: 202,
      accountId: 101,
      writeHold: "different_account",
    });
    rerender(switched);
    await waitFor(() => expect(run?.autoRequested).toBe(true));
    expect(appState?.open).toBe(true);
    expect(appState?.section).toBe("accounts");
    act(() => run!.clearAutoRequest());
    expect(run?.autoRequested).toBe(false);
    rerender(switched);
    await settle();
    expect(run?.autoRequested).toBe(false);
  });

  it("does not fire on an initial mount already in different_account without consent", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
      }),
      (value) => {
        run = value;
      },
      (state) => {
        appState = state;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
      }),
    );
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
  });

  it("does not treat startup verification settling as an in-session switch", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        accountId: 189215,
        verifiedAccountId: null,
        writeHold: "unverified",
      }),
      (value) => {
        run = value;
      },
      (state) => {
        appState = state;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    await settle();
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        accountId: 189215,
        verifiedAccountId: 226038,
        writeHold: "different_account",
      }),
    );
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
  });

  it("fires again when the stored consent names a different target account", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
      (value) => {
        run = value;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 101, consentedAt: "now" },
      }),
    );
    await waitFor(() => expect(run?.autoRequested).toBe(true));
  });

  it("never fires when the consent pair is already live", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
      (value) => {
        run = value;
      },
      (state) => {
        appState = state;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 202, consentedAt: "now" },
      }),
    );
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
  });

  it("fires for a new pair while still in different_account and dedupes a return", async () => {
    const sameDevice = makeHardcoverStatus({
      enabled: true,
      signedIn: true,
      verifiedAccountId: 202,
      accountId: 101,
    });
    const { rerender } = harness(sameDevice, (value) => {
      run = value;
    });
    await waitFor(() => expect(run).not.toBeNull());
    rerender({ ...sameDevice, writeHold: "different_account" });
    await waitFor(() => expect(run?.autoRequested).toBe(true));
    act(() => run!.clearAutoRequest());
    rerender({
      ...sameDevice,
      verifiedAccountId: 203,
      writeHold: "different_account",
    });
    await waitFor(() => expect(run?.autoRequested).toBe(true));
    act(() => run!.clearAutoRequest());
    rerender({ ...sameDevice, writeHold: "different_account" });
    await settle();
    expect(run?.autoRequested).toBe(false);
  });

  it("skips the auto-trigger while a recovery run is live and after it finishes", async () => {
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
      (value) => {
        run = value;
      },
      (state) => {
        appState = state;
      },
    );
    await waitFor(() => expect(run).not.toBeNull());
    act(() => emitBridgeEvent("hardcover-recovery-run", runState({ seq: 2, phase: "applying" })));
    await waitFor(() => expect(run?.running).toBe(true));
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
      }),
    );
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
    act(() => emitBridgeEvent("hardcover-recovery-run", runState({ seq: 3, phase: "done" })));
    await waitFor(() => expect(run?.running).toBe(false));
    await settle();
    expect(run?.autoRequested).toBe(false);
    expect(appState?.open).toBe(false);
  });
});
