import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverRebuildDialog } from "@/components/settings/HardcoverRebuildDialog";
import type { HardcoverStatus } from "@/lib/bridge";
import type { HardcoverRebuildPreview } from "../../electron/shared/hardcoverRebuild";
import { makeHardcoverStatus } from "./factories";
import {
  hardcoverRebuildCancelMock,
  hardcoverRebuildPreviewMock,
  invokeMock,
  mockInvoke,
} from "./mocks/bridge";

const PREVIEW_ID = "123e4567-e89b-42d3-a456-426614174000";
const PREVIEW: HardcoverRebuildPreview = {
  previewId: PREVIEW_ID,
  destination: { accountId: 202, username: "Elsewhere" },
  identityEpoch: 7,
  items: [
    {
      hardcoverBookId: 101,
      bookUids: ["a".repeat(32)],
      titles: ["Mixed evidence"],
      action: "add-entry",
      proposedStatus: "Currently Reading",
      destination: "missing",
      editionId: 11,
      destinationEditionId: null,
      localProgressPercent: 60,
      blankFields: [],
      preservedValues: [],
      readState: "not-checked",
      evidence: ["Local progress 60%", "Cached status Did Not Finish from account #101"],
      exclusionReason: null,
    },
    {
      hardcoverBookId: 102,
      bookUids: ["b".repeat(32)],
      titles: ["Existing entry"],
      action: "preserve",
      proposedStatus: "Read",
      destination: "existing",
      editionId: 12,
      destinationEditionId: 12,
      localProgressPercent: 100,
      blankFields: ["position"],
      preservedValues: ["status: Read", "position: 0 pages"],
      readState: "populated-position",
      evidence: ["Local progress 100%"],
      exclusionReason: null,
    },
  ],
  exceptions: [
    {
      kind: "lookup-failed",
      hardcoverBookId: 103,
      bookUids: ["c".repeat(32)],
      titles: ["Unavailable lookup"],
      message: "Destination lookup failed: fixture unavailable",
      sourceAccountId: null,
    },
    {
      kind: "source-confirmation-required",
      hardcoverBookId: 104,
      bookUids: ["d".repeat(32)],
      titles: ["Cached only"],
      message: "Cached status alone needs source confirmation.",
      sourceAccountId: 101,
    },
  ],
  totals: { addEntry: 1, fillBlankStatus: 0, preserved: 1, excluded: 0, exceptions: 2 },
  limitations: [
    "This installed version provides a read-only preview and does not restore positions.",
    "Ratings, reviews, lists, and historical reads are not restored.",
    "Current Hardcover documentation does not prove date-neutral status or read behavior.",
  ],
};

const SIGNED_IN = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  username: "Elsewhere",
  accountId: 101,
  verifiedAccountId: 202,
  writeHold: "different_account",
});

function renderDialog(status: HardcoverStatus = SIGNED_IN) {
  return render(<HardcoverRebuildDialog status={status} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
  hardcoverRebuildPreviewMock.mockResolvedValue(PREVIEW);
  hardcoverRebuildCancelMock.mockResolvedValue("cancelled");
});

describe("HardcoverRebuildDialog", () => {
  it("shows the read-only destination, totals, evidence, exceptions, and limitations", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));

    expect(await screen.findByTestId("hardcover-rebuild-destination")).toHaveTextContent(
      "Elsewhere (#202)",
    );
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent(
      "Add missing entries: 1",
    );
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent(
      "Preserved entries: 1",
    );
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent("Exceptions: 2");
    expect(screen.getByText("Mixed evidence")).toBeInTheDocument();
    expect(screen.getByText(/Local progress 60%/)).toBeInTheDocument();
    expect(screen.getByText(/Cached status Did Not Finish/)).toBeInTheDocument();
    expect(screen.queryByText("Suggested status: Read", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText(/position: 0 pages/)).toBeInTheDocument();
    expect(screen.getByText(/Destination lookup failed: fixture unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/date-neutral status or read behavior/)).toBeInTheDocument();
    expect(screen.getByText(/Ratings, reviews, lists, and historical reads/)).toBeInTheDocument();
    expect(screen.getByText("Destination entry: Missing", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Read state: Not checked", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Read state: Position populated", { exact: true })).toBeInTheDocument();
    expect(
      screen.getByText("Type: Destination lookup failed", { exact: true }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/not-checked|populated-position|lookup-failed/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/does not refresh tokens or rewrite sign-in state/),
    ).toBeInTheDocument();
    expect(screen.getByText(/pending automatic sync/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();
    expect(hardcoverRebuildPreviewMock).toHaveBeenCalledWith({});
    expect(invokeMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Confirm source #101 for this preview" }));
    await waitFor(() =>
      expect(hardcoverRebuildPreviewMock).toHaveBeenCalledWith({ confirmedSourceAccountId: 101 }),
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each(["cancel", "close", "escape", "outside"] as const)(
    "cancels the main preview through %s",
    async (mechanism) => {
      const user = userEvent.setup();
      renderDialog();
      await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));
      expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();

      if (mechanism === "cancel") {
        await user.click(screen.getByTestId("hardcover-rebuild-cancel"));
      } else if (mechanism === "close") {
        await user.click(screen.getByRole("button", { name: "Close" }));
      } else if (mechanism === "escape") {
        await user.keyboard("{Escape}");
      } else {
        await user.click(document.body);
      }

      await waitFor(() =>
        expect(hardcoverRebuildCancelMock).toHaveBeenCalledWith({ previewId: PREVIEW_ID }),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeInTheDocument(),
      );
      expect(invokeMock).not.toHaveBeenCalled();
    },
  );

  it("keeps the preview open for settings interactions until the status changes", async () => {
    const user = userEvent.setup();
    render(
      <div data-testid="hardcover-settings">
        <button type="button">Settings action</button>
        <HardcoverRebuildDialog status={SIGNED_IN} />
      </div>,
    );
    await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));
    expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Settings action" }));

    expect(screen.getByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();
    expect(hardcoverRebuildCancelMock).not.toHaveBeenCalled();
  });

  it.each(["account", "sign-out", "switch-off", "binding"] as const)(
    "invalidates a visible preview on %s",
    async (change) => {
      const user = userEvent.setup();
      const view = renderDialog();
      await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));
      expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();

      const next =
        change === "account"
          ? { ...SIGNED_IN, username: "Third", verifiedAccountId: 203 }
          : change === "sign-out"
            ? { ...SIGNED_IN, signedIn: false, username: null, verifiedAccountId: null }
            : change === "switch-off"
              ? { ...SIGNED_IN, enabled: false }
              : { ...SIGNED_IN, accountId: 303 };
      view.rerender(<HardcoverRebuildDialog status={next} />);

      await waitFor(() =>
        expect(hardcoverRebuildCancelMock).toHaveBeenCalledWith({ previewId: PREVIEW_ID }),
      );
      expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeInTheDocument();
    },
  );

  it("suppresses and cancels a late response after the account changes", async () => {
    const user = userEvent.setup();
    let resolve!: (preview: HardcoverRebuildPreview) => void;
    hardcoverRebuildPreviewMock.mockReturnValueOnce(
      new Promise<HardcoverRebuildPreview>((done) => {
        resolve = done;
      }),
    );
    const view = renderDialog();
    await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));

    view.rerender(<HardcoverRebuildDialog status={{ ...SIGNED_IN, verifiedAccountId: 203 }} />);
    await act(async () => resolve(PREVIEW));

    await waitFor(() =>
      expect(hardcoverRebuildCancelMock).toHaveBeenCalledWith({ previewId: PREVIEW_ID }),
    );
    expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeInTheDocument();
  });

  it("distinguishes an unchecked destination from a failed lookup", async () => {
    const user = userEvent.setup();
    const preview: HardcoverRebuildPreview = {
      ...PREVIEW,
      items: [
        {
          ...PREVIEW.items[0]!,
          hardcoverBookId: 105,
          titles: ["Unchecked record"],
          action: "exclude",
          proposedStatus: null,
          destination: "not-checked",
          exclusionReason: "Match only supplies no reading intent.",
        },
        {
          ...PREVIEW.items[0]!,
          hardcoverBookId: 106,
          titles: ["Failed lookup record"],
          action: "exclude",
          destination: "lookup-failed",
          exclusionReason: "The destination could not be read.",
        },
      ],
    };
    hardcoverRebuildPreviewMock.mockResolvedValueOnce(preview);
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));

    expect(await screen.findByText("Destination entry: Not checked")).toBeInTheDocument();
    expect(screen.getByText("Destination entry: Lookup failed")).toBeInTheDocument();
    expect(screen.getAllByText(/^Destination entry:/)).toHaveLength(2);
  });

  it("shows a preview failure without offering an apply action", async () => {
    const user = userEvent.setup();
    hardcoverRebuildPreviewMock.mockRejectedValueOnce(new Error("Destination unverified"));
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Rebuild my Hardcover library" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Destination unverified");
    expect(screen.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("hardcover-rebuild-cancel")).toBeInTheDocument();
  });
});
