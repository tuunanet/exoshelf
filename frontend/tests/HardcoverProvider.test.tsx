import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, render, screen, waitFor } from "@testing-library/react";

import { HardcoverSettings } from "@/components/settings/HardcoverSettings";
import { HardcoverProvider } from "@/state/HardcoverProvider";
import { useHardcover } from "@/state/hardcoverState";
import type { HardcoverStatus } from "@/lib/bridge";
import { makeHardcoverStatus } from "./factories";
import { emitBridgeEvent, hardcoverStatusMock, mockInvoke } from "./mocks/bridge";

const SIGNED_IN = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  username: "Reader",
  accountId: 101,
  verifiedAccountId: 101,
});
const SIGNED_OUT = makeHardcoverStatus({
  enabled: true,
  signedIn: false,
  username: null,
  accountId: 101,
  verifiedAccountId: null,
});

function StatusView() {
  const context = useHardcover();
  return (
    <>
      <p data-testid="provider-status">{context?.status?.username ?? "none"}</p>
      <button type="button" onClick={() => context?.setStatus(SIGNED_IN)}>
        Use direct status
      </button>
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
});

describe("HardcoverProvider", () => {
  it("refreshes stale settings surfaces after a main-originated change", async () => {
    hardcoverStatusMock.mockResolvedValueOnce(SIGNED_IN).mockResolvedValueOnce(SIGNED_OUT);
    render(
      <HardcoverProvider>
        <HardcoverSettings />
      </HardcoverProvider>,
    );
    expect(await screen.findByTestId("hardcover-username")).toHaveTextContent("Reader");
    expect(screen.getByTestId("hardcover-rebuild-open")).toBeInTheDocument();

    act(() => emitBridgeEvent("hardcover-settings-changed", {}));

    expect(await screen.findByTestId("hardcover-sign-in")).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-rebuild-open")).not.toBeInTheDocument();
  });

  it("closes stale surfaces when a main change cannot be refreshed", async () => {
    hardcoverStatusMock
      .mockResolvedValueOnce(SIGNED_IN)
      .mockRejectedValueOnce(new Error("fixture offline"));
    render(
      <HardcoverProvider>
        <HardcoverSettings />
      </HardcoverProvider>,
    );
    expect(await screen.findByTestId("hardcover-username")).toHaveTextContent("Reader");
    expect(screen.getByTestId("hardcover-rebuild-open")).toBeInTheDocument();

    act(() => emitBridgeEvent("hardcover-settings-changed", {}));

    await waitFor(() =>
      expect(screen.queryByTestId("hardcover-rebuild-open")).not.toBeInTheDocument(),
    );
  });

  it("does not let a delayed event refresh overwrite a direct settings action", async () => {
    let resolveEvent!: (status: HardcoverStatus) => void;
    hardcoverStatusMock.mockResolvedValueOnce(SIGNED_OUT).mockImplementationOnce(
      () =>
        new Promise<HardcoverStatus>((resolve) => {
          resolveEvent = resolve;
        }),
    );
    render(
      <HardcoverProvider>
        <StatusView />
      </HardcoverProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("provider-status")).toHaveTextContent("none"));

    act(() => emitBridgeEvent("hardcover-settings-changed", {}));
    act(() => screen.getByRole("button", { name: "Use direct status" }).click());
    expect(screen.getByTestId("provider-status")).toHaveTextContent("Reader");
    await act(async () => resolveEvent(SIGNED_OUT));

    expect(screen.getByTestId("provider-status")).toHaveTextContent("Reader");
  });

  it("does not let a delayed status response overwrite a newer main event", async () => {
    let resolveInitial!: (status: HardcoverStatus) => void;
    hardcoverStatusMock
      .mockImplementationOnce(
        () =>
          new Promise<HardcoverStatus>((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockResolvedValueOnce(SIGNED_IN);
    render(
      <HardcoverProvider>
        <StatusView />
      </HardcoverProvider>,
    );

    act(() => emitBridgeEvent("hardcover-settings-changed", {}));
    await waitFor(() => expect(screen.getByTestId("provider-status")).toHaveTextContent("Reader"));
    await act(async () => resolveInitial(SIGNED_OUT));

    expect(screen.getByTestId("provider-status")).toHaveTextContent("Reader");
  });
});
