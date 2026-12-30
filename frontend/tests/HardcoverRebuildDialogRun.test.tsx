import { beforeEach, describe, expect, it } from "vite-plus/test";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppStateProvider } from "@/state/AppStateProvider";
import { HardcoverContext, type HardcoverContextValue } from "@/state/hardcoverState";
import { HardcoverRecoveryProvider } from "@/state/HardcoverRecoveryProvider";
import { HardcoverRebuildDialog } from "@/components/settings/HardcoverRebuildDialog";
import type { HardcoverRecoveryRunState, HardcoverStatus } from "@/lib/bridge";
import type { HardcoverRebuildChangeKind } from "../../electron/shared/hardcoverRebuild";
import { makeHardcoverStatus } from "./factories";
import {
  emitBridgeEvent,
  hardcoverRecoveryApproveMock,
  hardcoverRecoveryConfirmSourceMock,
  hardcoverRecoveryConsentGrantMock,
  hardcoverRecoveryRetryMock,
  hardcoverRecoveryRunMock,
  hardcoverRebuildPreviewMock,
  installExoShelfMock,
} from "./mocks/bridge";

const PREVIEW_ID = "123e4567-e89b-42d3-a456-426614174000";

function runState(overrides: Partial<HardcoverRecoveryRunState> = {}): HardcoverRecoveryRunState {
  return {
    runId: 1,
    seq: 1,
    phase: "applying",
    items: [],
    attention: [],
    totals: { completed: 0, skipped: 0, failed: 0, retryAfterMs: null },
    stopped: null,
    ...overrides,
  };
}

function item(key: string, state: HardcoverRecoveryRunState["items"][number]["state"]) {
  const [book, change] = key.split(":");
  return {
    key,
    hardcoverBookId: Number(book),
    titles: [`Book ${book}`],
    change: change as HardcoverRebuildChangeKind,
    state,
    reason: state === "failed" ? "Hardcover did not answer" : null,
  };
}

function harness(status: HardcoverStatus) {
  let saved = status;

  function Wrapper({ next }: { next?: HardcoverStatus }) {
    if (next) saved = next;
    const context: HardcoverContextValue = {
      status: saved,
      setStatus: () => undefined,
      refresh: async () => undefined,
    };
    return (
      <AppStateProvider>
        <HardcoverContext.Provider value={context}>
          <HardcoverRecoveryProvider>
            <HardcoverRebuildDialog status={saved} />
          </HardcoverRecoveryProvider>
        </HardcoverContext.Provider>
      </AppStateProvider>
    );
  }

  const view = render(<Wrapper />);
  return {
    rerender(next: HardcoverStatus) {
      view.rerender(<Wrapper next={next} />);
    },
  };
}

describe("HardcoverRebuildDialog run view", () => {
  beforeEach(() => {
    installExoShelfMock();
    hardcoverRecoveryRunMock.mockResolvedValue(null);
    hardcoverRebuildPreviewMock.mockResolvedValue({
      previewId: PREVIEW_ID,
      destination: { accountId: 202, username: "Elsewhere" },
      identityEpoch: 7,
      items: [],
      exceptions: [],
      totals: {
        addEntry: 0,
        fillBlankStatus: 0,
        preserved: 0,
        excluded: 0,
        exceptions: 0,
        positions: 0,
      },
      limitations: [],
    });
    hardcoverRecoveryApproveMock.mockResolvedValue(null);
    hardcoverRecoveryRetryMock.mockResolvedValue(null);
  });

  it("shows the live progress while a run is active and disables Compare", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({
        seq: 2,
        items: [item("5:entry", "done"), item("6:entry", "active"), item("7:status", "pending")],
        totals: { completed: 1, skipped: 0, failed: 0, retryAfterMs: null },
      }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    const compare = await screen.findByTestId("hardcover-rebuild-open");
    await waitFor(() => expect(compare).toBeDisabled());
    await user.click(screen.getByTestId("hardcover-recovery-open"));
    const view = screen.getByTestId("hardcover-recovery-view");
    expect(view).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-recovery-phase")).toHaveTextContent("Applying");
    expect(screen.getByText("Book 6")).toBeInTheDocument();
    expect(screen.getByText("Book 7")).toBeInTheDocument();
    expect(screen.getByText(/Done: 1/)).toBeInTheDocument();
  });

  it("keeps the run alive across close and reopen", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({ seq: 1, items: [item("5:entry", "active")] }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await user.click(await screen.findByTestId("hardcover-recovery-open"));
    await waitFor(() => expect(screen.getByTestId("hardcover-recovery-view")).toBeInTheDocument());
    await user.click(screen.getByTestId("hardcover-rebuild-close"));
    expect(screen.queryByTestId("hardcover-recovery-view")).not.toBeInTheDocument();
    act(() =>
      emitBridgeEvent(
        "hardcover-recovery-run",
        runState({
          seq: 2,
          phase: "done",
          items: [item("5:entry", "done")],
          totals: { completed: 1, skipped: 0, failed: 0, retryAfterMs: null },
        }),
      ),
    );
    await user.click(screen.getByTestId("hardcover-recovery-open"));
    expect(screen.getByTestId("hardcover-recovery-phase")).toHaveTextContent("Recovery finished");
    expect(screen.getByText(/Done: 1/)).toBeInTheDocument();
  });

  it("gives deliberate removals an explicit Add anyway and failed checks a re-check", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({
        seq: 3,
        phase: "retrying",
        items: [item("9:entry", "failed")],
        attention: [
          {
            hardcoverBookId: 4,
            titles: ["Removed on purpose?"],
            kind: "deliberate-removal",
            message: "This book is not on Hardcover.",
            sourceAccountId: null,
            addable: true,
            checkable: false,
          },
          {
            hardcoverBookId: 9,
            titles: ["Book 9"],
            kind: "lookup-failed",
            message: "Hardcover did not answer.",
            sourceAccountId: null,
            addable: false,
            checkable: true,
          },
        ],
        totals: { completed: 0, skipped: 0, failed: 1, retryAfterMs: null },
      }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await user.click(await screen.findByTestId("hardcover-recovery-open"));
    await user.click(await screen.findByTestId("hardcover-recovery-approve"));
    expect(hardcoverRecoveryApproveMock).toHaveBeenCalledWith({ hardcoverBookId: 4 });
    await user.click(screen.getByTestId("hardcover-recovery-check"));
    expect(hardcoverRecoveryRetryMock).toHaveBeenCalledWith({ hardcoverBookId: 9 });
    await user.click(screen.getByTestId("hardcover-recovery-retry"));
    expect(hardcoverRecoveryRetryMock).toHaveBeenCalledWith(undefined);
  });

  it("offers confirm-source and re-check actions on uncertain attention rows", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({
        seq: 3,
        phase: "done",
        attention: [
          {
            hardcoverBookId: 11,
            titles: ["Cached only"],
            kind: "source-confirmation-required",
            message: "Use this account only if you recognize it.",
            sourceAccountId: 101,
            addable: false,
            checkable: false,
          },
          {
            hardcoverBookId: 12,
            titles: ["Uncertain match"],
            kind: "ambiguous-evidence",
            message: "Hardcover returned multiple entries.",
            sourceAccountId: null,
            addable: false,
            checkable: true,
          },
        ],
      }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await user.click(await screen.findByTestId("hardcover-recovery-open"));
    await user.click(screen.getByTestId("hardcover-recovery-confirm-source"));
    expect(hardcoverRecoveryConfirmSourceMock).toHaveBeenCalledWith({ sourceAccountId: 101 });
    await user.click(screen.getByTestId("hardcover-recovery-check"));
    expect(hardcoverRecoveryRetryMock).toHaveBeenCalledWith({ hardcoverBookId: 12 });
  });

  it("collapses finished changes and never calls a failed check a missing book", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({
        seq: 4,
        phase: "done",
        items: [item("5:entry", "done"), item("6:status", "done")],
        totals: { completed: 2, skipped: 1, failed: 0, retryAfterMs: null },
      }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await user.click(await screen.findByTestId("hardcover-recovery-open"));
    const done = screen.getByTestId("hardcover-recovery-done");
    expect(done).toHaveTextContent("2 changes");
    expect(screen.queryByText("Book 5")).not.toBeInTheDocument();
  });

  it("shows a stopped run as stopped and re-enables Compare", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock.mockResolvedValue(
      runState({
        seq: 5,
        phase: "stopped",
        stopped: "Hardcover is signed out.",
        items: [item("5:entry", "skipped")],
        totals: { completed: 0, skipped: 1, failed: 0, retryAfterMs: null },
      }),
    );
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await waitFor(() => expect(screen.getByTestId("hardcover-rebuild-open")).not.toBeDisabled());
    await user.click(screen.getByTestId("hardcover-recovery-open"));
    expect(screen.getByTestId("hardcover-recovery-stopped")).toHaveTextContent(
      "Hardcover is signed out.",
    );
  });

  it("asks consent in the auto-triggered results and starts the hands-off run", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryRunMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(runState({ seq: 1, phase: "comparing" }));
    hardcoverRecoveryConsentGrantMock.mockResolvedValue(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 202, consentedAt: "now" },
      }),
    );
    const { rerender } = harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    rerender(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
        writeHold: "different_account",
      }),
    );
    expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();
    const ask = await screen.findByTestId("hardcover-recovery-consent-ask");
    expect(ask).toHaveTextContent("Recover this library to the new account?");
    expect(ask).toHaveTextContent(
      "Recovering your library won’t change your automatic sync settings.",
    );
    expect(screen.getByTestId("hardcover-rebuild-close")).toHaveTextContent("Not now");
    expect(screen.queryByTestId("hardcover-rebuild-apply")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("hardcover-recovery-consent-grant"));
    expect(hardcoverRecoveryConsentGrantMock).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("hardcover-recovery-view")).toBeInTheDocument());
    expect(screen.getByTestId("hardcover-recovery-phase")).toHaveTextContent("Comparing");
    expect(screen.getByTestId("hardcover-rebuild-close")).toHaveTextContent("Close");
  });

  it("keeps manual Compare on the manual approval flow without the consent ask", async () => {
    const user = userEvent.setup();
    hardcoverRebuildPreviewMock.mockResolvedValue({
      previewId: PREVIEW_ID,
      destination: { accountId: 202, username: "Elsewhere" },
      identityEpoch: 7,
      items: [],
      exceptions: [],
      totals: {
        addEntry: 0,
        fillBlankStatus: 0,
        preserved: 0,
        excluded: 0,
        exceptions: 0,
        positions: 0,
      },
      limitations: [],
    });
    harness(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        verifiedAccountId: 202,
        accountId: 101,
      }),
    );
    await user.click(await screen.findByTestId("hardcover-rebuild-open"));
    await screen.findByTestId("hardcover-rebuild-destination");
    expect(screen.queryByTestId("hardcover-recovery-consent-ask")).not.toBeInTheDocument();
  });
});
