import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverSettings } from "@/components/settings/HardcoverSettings";
import { HardcoverProvider } from "@/state/HardcoverProvider";
import type { HardcoverStatus } from "@/lib/bridge";
import { makeHardcoverStatus } from "./factories";
import {
  hardcoverConfirmAccountMock,
  hardcoverDeclineAccountMock,
  hardcoverSignInMock,
  hardcoverSignOutMock,
  hardcoverStatusMock,
  invokeMock,
  mockInvoke,
} from "./mocks/bridge";

const OFF: HardcoverStatus = makeHardcoverStatus({
  enabled: false,
  signedIn: false,
  username: null,
  error: null,
});
const ON_SIGNED_OUT: HardcoverStatus = makeHardcoverStatus({
  enabled: true,
  signedIn: false,
  username: null,
  error: null,
});
const SIGNED_IN: HardcoverStatus = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  username: "Reader",
  error: null,
});

beforeEach(() => {
  localStorage.removeItem("exoshelf.hardcover.hasSwitchedAccounts");
  vi.clearAllMocks();
  mockInvoke({});
  hardcoverStatusMock.mockResolvedValue(OFF);
  hardcoverSignInMock.mockResolvedValue(SIGNED_IN);
  hardcoverSignOutMock.mockResolvedValue(ON_SIGNED_OUT);
});

function renderSettings(status: HardcoverStatus) {
  hardcoverStatusMock.mockResolvedValue(status);
  return render(
    <HardcoverProvider>
      <HardcoverSettings />
    </HardcoverProvider>,
  );
}

describe("HardcoverSettings", () => {
  it("shows only the switch when Hardcover is off", async () => {
    renderSettings(OFF);

    const toggle = await screen.findByTestId("hardcover-enabled");
    expect(toggle).not.toBeChecked();
    expect(screen.queryByTestId("hardcover-sign-in")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-sign-out")).not.toBeInTheDocument();
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
  });

  it("turns the switch on and persists it through the sidecar", async () => {
    const user = userEvent.setup();
    renderSettings(OFF);
    const toggle = await screen.findByTestId("hardcover-enabled");

    hardcoverStatusMock.mockResolvedValue(ON_SIGNED_OUT);
    mockInvoke({ hardcover_set_enabled: ON_SIGNED_OUT });
    await user.click(toggle);

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("hardcover_set_enabled", { enabled: true }),
    );
    expect(await screen.findByTestId("hardcover-sign-in")).toBeInTheDocument();
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-rebuild-open")).not.toBeInTheDocument();
  });

  it("signs in and shows the account", async () => {
    const user = userEvent.setup();
    renderSettings(ON_SIGNED_OUT);

    await user.click(await screen.findByTestId("hardcover-sign-in"));

    await waitFor(() => expect(hardcoverSignInMock).toHaveBeenCalledOnce());
    expect(await screen.findByTestId("hardcover-username")).toHaveTextContent("Reader");
    expect(screen.getByTestId("hardcover-sign-out")).toBeInTheDocument();
  });

  it("signs out and returns to the not-signed-in state", async () => {
    const user = userEvent.setup();
    hardcoverStatusMock.mockResolvedValue(SIGNED_IN);
    render(
      <HardcoverProvider>
        <HardcoverSettings />
      </HardcoverProvider>,
    );

    expect(await screen.findByTestId("hardcover-username")).toHaveTextContent("Reader");
    await user.click(screen.getByTestId("hardcover-sign-out"));

    await waitFor(() => expect(hardcoverSignOutMock).toHaveBeenCalledOnce());
    expect(await screen.findByTestId("hardcover-sign-in")).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-sign-out")).not.toBeInTheDocument();
  });

  it("shows a sign-in failure", async () => {
    const user = userEvent.setup();
    renderSettings(ON_SIGNED_OUT);
    hardcoverSignInMock.mockRejectedValue(
      new Error("Hardcover sign-in is not configured in this build."),
    );

    await user.click(await screen.findByTestId("hardcover-sign-in"));

    expect(await screen.findByTestId("hardcover-error")).toHaveTextContent(
      "not configured in this build",
    );
  });

  it("restarts a pending sign-in when the browser has not answered", async () => {
    const user = userEvent.setup();
    renderSettings(ON_SIGNED_OUT);
    let finishFirst!: (status: HardcoverStatus) => void;
    hardcoverSignInMock.mockImplementationOnce(
      () =>
        new Promise<HardcoverStatus>((resolve) => {
          finishFirst = resolve;
        }),
    );

    await user.click(await screen.findByTestId("hardcover-sign-in"));
    const restart = screen.getByTestId("hardcover-sign-in");
    expect(restart).toBeEnabled();
    expect(restart).toHaveTextContent("Restart sign-in");

    hardcoverSignInMock.mockResolvedValueOnce(SIGNED_IN);
    await user.click(restart);

    expect(await screen.findByTestId("hardcover-username")).toHaveTextContent("Reader");
    await act(async () => {
      finishFirst(ON_SIGNED_OUT);
    });
    expect(screen.getByTestId("hardcover-username")).toHaveTextContent("Reader");
  });

  it("shows a persisted connection error beside the Sign in action", async () => {
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: false,
        username: null,
        error: "Your Hardcover sign-in expired. Sign in again.",
      }),
    );

    expect(await screen.findByTestId("hardcover-sign-in")).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-error")).toHaveTextContent(
      "Your Hardcover sign-in expired",
    );
  });

  it("explains the pause while the account identity is unverified", async () => {
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: null,
        writeHold: "unverified",
      }),
    );

    expect(await screen.findByTestId("hardcover-hold")).toHaveTextContent(
      "could not verify which Hardcover account is signed in",
    );
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-rebuild-open")).not.toBeInTheDocument();
  });

  it("keeps the comparison under Advanced for a single verified account", async () => {
    const user = userEvent.setup();
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
        writeHold: "none",
      }),
    );

    const advanced = await screen.findByText("Advanced");
    expect(screen.getByTestId("hardcover-rebuild-open")).not.toBeVisible();
    await user.click(advanced);
    expect(screen.getByRole("button", { name: "Compare with Hardcover" })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Missing books on Hardcover?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Check which books you’ve started or finished on this device are missing from your Hardcover library.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-sync-choice")).not.toBeInTheDocument();
    await user.click(advanced);
    expect(screen.getByTestId("hardcover-rebuild-open")).not.toBeVisible();
  });

  it("keeps comparison visible after returning to the original account without choosing sync", async () => {
    hardcoverStatusMock.mockResolvedValue({
      ...SIGNED_IN,
      accountId: 101,
      verifiedAccountId: 202,
      writeHold: "different_account",
    });
    const switched = render(<HardcoverProvider>{null}</HardcoverProvider>);
    await waitFor(() =>
      expect(localStorage.getItem("exoshelf.hardcover.hasSwitchedAccounts")).toBe("true"),
    );
    switched.unmount();
    renderSettings({ ...SIGNED_IN, accountId: 101, verifiedAccountId: 101, writeHold: "none" });
    expect(await screen.findByTestId("hardcover-rebuild-open")).toBeVisible();
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-sync-choice")).not.toBeInTheDocument();
  });

  it("recognizes a previous switch from another account’s saved sync choice", async () => {
    renderSettings({
      ...SIGNED_IN,
      accountId: 101,
      verifiedAccountId: 101,
      writeHold: "none",
      syncChoice: { accountId: 202, choice: "paused", consentedAt: "2026-01-01T00:00:00.000Z" },
    });
    expect(await screen.findByTestId("hardcover-rebuild-open")).toBeVisible();
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-sync-choice")).not.toBeInTheDocument();
  });

  it("asks the reader to choose after an account change, naming the verified destination", async () => {
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Elsewhere",
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
      }),
    );

    const section = await screen.findByTestId("hardcover-sync-choice");
    expect(screen.getByTestId("hardcover-rebuild-open")).toBeVisible();
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(section).toHaveTextContent("Automatic syncing is paused until you choose");
    expect(screen.getByTestId("hardcover-sync-destination")).toHaveTextContent("Elsewhere (#202)");
    expect(screen.getByTestId("hardcover-sync-future")).not.toBePressed();
    expect(screen.getByTestId("hardcover-sync-pause")).not.toBePressed();
    expect(screen.queryByTestId("hardcover-hold")).not.toBeInTheDocument();
  });

  it("records a future-only decision and shows it as the active choice", async () => {
    const user = userEvent.setup();
    const decided = makeHardcoverStatus({
      enabled: true,
      signedIn: true,
      username: "Elsewhere",
      accountId: 101,
      verifiedAccountId: 202,
      writeHold: "different_account",
      syncChoice: {
        accountId: 202,
        choice: "future_only",
        consentedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    mockInvoke({ hardcover_set_sync_choice: decided });
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Elsewhere",
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
      }),
    );

    await user.click(await screen.findByTestId("hardcover-sync-future"));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("hardcover_set_sync_choice", {
        choice: "future_only",
      }),
    );
    expect(await screen.findByTestId("hardcover-sync-state")).toHaveTextContent(
      "Future-only sync is on",
    );
    expect(screen.getByTestId("hardcover-sync-future")).toBePressed();
    expect(screen.getByTestId("hardcover-sync-pause")).not.toBePressed();
  });

  it("records an explicit pause as the reader's own decision", async () => {
    const user = userEvent.setup();
    const decided = makeHardcoverStatus({
      enabled: true,
      signedIn: true,
      username: "Elsewhere",
      accountId: 101,
      verifiedAccountId: 202,
      writeHold: "different_account",
      syncChoice: { accountId: 202, choice: "paused", consentedAt: "2026-01-01T00:00:00.000Z" },
    });
    mockInvoke({ hardcover_set_sync_choice: decided });
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Elsewhere",
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
      }),
    );

    await user.click(await screen.findByTestId("hardcover-sync-pause"));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("hardcover_set_sync_choice", { choice: "paused" }),
    );
    expect(await screen.findByTestId("hardcover-sync-state")).toHaveTextContent(
      "Syncing is paused — your choice",
    );
    expect(screen.getByTestId("hardcover-sync-pause")).toBePressed();
  });

  it("never applies a decision that belongs to a different account", async () => {
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Third",
        accountId: 101,
        verifiedAccountId: 203,
        writeHold: "different_account",
        syncChoice: {
          accountId: 202,
          choice: "future_only",
          consentedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    );

    const section = await screen.findByTestId("hardcover-sync-choice");
    expect(section).toHaveTextContent("Automatic syncing is paused until you choose");
    expect(screen.getByTestId("hardcover-sync-destination")).toHaveTextContent("Third (#203)");
    expect(screen.getByTestId("hardcover-sync-future")).not.toBePressed();
    expect(screen.getByTestId("hardcover-sync-pause")).not.toBePressed();
  });

  it("asks once whether the signed-in account owns the held work, then binds", async () => {
    const user = userEvent.setup();
    hardcoverConfirmAccountMock.mockResolvedValue(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
        writeHold: "none",
      }),
    );
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: null,
        verifiedAccountId: 101,
        writeHold: "legacy_pending",
      }),
    );

    const prompt = await screen.findByTestId("hardcover-legacy-prompt");
    expect(prompt).toHaveTextContent("holds reading progress and cached activity");
    await user.click(screen.getByTestId("hardcover-legacy-confirm"));

    await waitFor(() => expect(hardcoverConfirmAccountMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByTestId("hardcover-hold")).not.toBeInTheDocument());
    expect(screen.queryByTestId("hardcover-legacy-prompt")).not.toBeInTheDocument();
  });

  it("keeps the held work paused when the prompt is declined", async () => {
    const user = userEvent.setup();
    hardcoverDeclineAccountMock.mockResolvedValue(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: null,
        verifiedAccountId: 101,
        writeHold: "legacy_declined",
      }),
    );
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: null,
        verifiedAccountId: 101,
        writeHold: "legacy_pending",
      }),
    );

    await screen.findByTestId("hardcover-legacy-prompt");
    await user.click(screen.getByTestId("hardcover-legacy-decline"));

    await waitFor(() => expect(hardcoverDeclineAccountMock).toHaveBeenCalledOnce());
    const hold = await screen.findByTestId("hardcover-hold");
    expect(hold).toHaveTextContent("never sent automatically");
  });
});
