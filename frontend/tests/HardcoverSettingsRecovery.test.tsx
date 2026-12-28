import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverSettings } from "@/components/settings/HardcoverSettings";
import { AppStateProvider } from "@/state/AppStateProvider";
import { HardcoverProvider } from "@/state/HardcoverProvider";
import { HardcoverRecoveryProvider } from "@/state/HardcoverRecoveryProvider";
import type { HardcoverStatus } from "@/lib/bridge";
import { makeHardcoverStatus } from "./factories";
import {
  hardcoverRecoveryConsentGrantMock,
  hardcoverRecoveryConsentRevokeMock,
  hardcoverRebuildPreviewMock,
  hardcoverStatusMock,
  mockInvoke,
} from "./mocks/bridge";

const PREVIEW_ID = "123e4567-e89b-42d3-a456-426614174000";

function statusOf(overrides: Partial<HardcoverStatus> = {}): HardcoverStatus {
  return makeHardcoverStatus({
    enabled: true,
    signedIn: true,
    username: "Reader",
    accountId: 101,
    verifiedAccountId: 202,
    ...overrides,
  });
}

function renderSettings(status: HardcoverStatus) {
  hardcoverStatusMock.mockResolvedValue(status);
  return render(
    <AppStateProvider>
      <HardcoverProvider>
        <HardcoverRecoveryProvider>
          <HardcoverSettings />
        </HardcoverRecoveryProvider>
      </HardcoverProvider>
    </AppStateProvider>,
  );
}

beforeEach(() => {
  localStorage.removeItem("exoshelf.hardcover.hasSwitchedAccounts");
  vi.clearAllMocks();
  mockInvoke({});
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
});

describe("HardcoverSettings recovery controls", () => {
  it("offers Recover this library and the revoke control when a consent record exists", async () => {
    const user = userEvent.setup();
    hardcoverRecoveryConsentGrantMock.mockResolvedValue(
      statusOf({
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 202, consentedAt: "now" },
      }),
    );
    renderSettings(
      statusOf({
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 202, consentedAt: "now" },
      }),
    );
    const start = await screen.findByTestId("hardcover-recovery-start");
    const revoke = screen.getByTestId("hardcover-recovery-revoke");
    expect(screen.getByTestId("hardcover-sync-choice")).toBeInTheDocument();
    await user.click(start);
    expect(hardcoverRecoveryConsentGrantMock).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeNull());
    await user.click(screen.getByTestId("hardcover-rebuild-close"));
    await waitFor(() => expect(screen.queryByTestId("hardcover-rebuild-dialog")).toBeNull());
    expect(revoke).toBeEnabled();
    await user.click(revoke);
    expect(hardcoverRecoveryConsentRevokeMock).toHaveBeenCalled();
  });

  it("hides the revoke control without a consent record and still offers recovery", async () => {
    renderSettings(statusOf());
    expect(await screen.findByTestId("hardcover-recovery-start")).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-recovery-revoke")).not.toBeInTheDocument();
  });

  it("labels a consent for another pair as not active for this one", async () => {
    renderSettings(
      statusOf({
        writeHold: "different_account",
        recoveryConsent: { deviceAccountId: 101, targetAccountId: 303, consentedAt: "now" },
      }),
    );
    expect(await screen.findByTestId("hardcover-recovery-start")).toBeInTheDocument();
    expect(
      screen.queryByText(/Hands-off recovery for this account pair is allowed/),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("hardcover-recovery-consent")).toHaveTextContent(
      /different account pair/,
    );
    expect(screen.getByTestId("hardcover-recovery-revoke")).toBeEnabled();
  });
});
