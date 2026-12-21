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

  it("explains the pause while a different account holds the device's work", async () => {
    renderSettings(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "SomeoneElse",
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
      }),
    );

    const hold = await screen.findByTestId("hardcover-hold");
    expect(hold).toHaveTextContent("Paused: a different Hardcover account is signed in");
    expect(hold).toHaveTextContent("belongs to your previous account");
    expect(screen.queryByTestId("hardcover-legacy-prompt")).not.toBeInTheDocument();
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
