import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverRebuildDialog } from "@/components/settings/HardcoverRebuildDialog";
import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildPreview,
} from "../../electron/shared/hardcoverRebuild";
import { makeHardcoverStatus } from "./factories";
import {
  hardcoverRebuildApplyMock,
  hardcoverRebuildCancelMock,
  hardcoverRebuildPreviewMock,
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
      titles: ["Mid-book"],
      action: "fill-blank-status",
      proposedStatus: "Currently Reading",
      destination: "existing",
      editionId: 11,
      destinationEditionId: 11,
      localProgressPercent: 60,
      blankFields: ["status", "position"],
      preservedValues: [],
      readState: "blank-position",
      evidence: [],
      exclusionReason: null,
      statusProposal: { userBookId: 5001, statusId: 2 },
      positionProposal: { userBookId: 5001, page: 240 },
      positionSkipReason: null,
      datedReadIds: [],
    },
    {
      hardcoverBookId: 102,
      bookUids: ["b".repeat(32)],
      titles: ["Finished book"],
      action: "preserve",
      proposedStatus: "Read",
      destination: "existing",
      editionId: 12,
      destinationEditionId: 12,
      localProgressPercent: 100,
      blankFields: ["position"],
      preservedValues: [],
      readState: "no-read",
      evidence: [],
      exclusionReason: null,
      statusProposal: null,
      positionProposal: null,
      positionSkipReason:
        "ExoShelf doesn’t know the finishing date, so it won’t add this position.",
      datedReadIds: [],
    },
  ],
  exceptions: [],
  totals: {
    addEntry: 0,
    fillBlankStatus: 1,
    preserved: 1,
    excluded: 0,
    exceptions: 0,
    positions: 1,
  },
  limitations: ["Example limitation"],
};

const SIGNED_IN = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  username: "Elsewhere",
  accountId: 101,
  verifiedAccountId: 202,
});

function applyResult(overrides: Partial<HardcoverRebuildApplyResult> = {}) {
  return {
    completed: 1,
    skipped: 1,
    failed: 0,
    outcomes: [
      {
        hardcoverBookId: 101,
        titles: ["Mid-book"],
        change: "position" as const,
        outcome: "completed" as const,
        reason: "The position was filled on Hardcover.",
      },
      {
        hardcoverBookId: 102,
        titles: ["Finished book"],
        change: "status" as const,
        outcome: "skipped" as const,
        reason: "This book changed since the comparison.",
      },
    ],
    retryAvailable: false,
    retryAfterMs: null,
    stopped: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
  hardcoverRebuildPreviewMock.mockResolvedValue(PREVIEW);
  hardcoverRebuildCancelMock.mockResolvedValue("cancelled");
  hardcoverRebuildApplyMock.mockResolvedValue(applyResult());
});

describe("HardcoverRebuildDialog apply", () => {
  it("offers one apply action for the summary and explains what it fills", async () => {
    const user = userEvent.setup();
    render(<HardcoverRebuildDialog status={SIGNED_IN} />);

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect(await screen.findByText("Missing positions: 1")).toBeInTheDocument();
    expect(
      screen.getByText(
        "ExoShelf can restore the missing statuses and fill the missing positions below.",
      ),
    ).toBeInTheDocument();
    // The approval discloses the write-then-clear policy before Apply.
    expect(
      screen.getByText(
        /Statuses are restored without reading dates\. Hardcover briefly records the change and ExoShelf clears the dates right after\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Suggested position: page 240")).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-rebuild-unchanged")).not.toHaveAttribute("open");
    await user.click(screen.getByText("Unchanged (1)"));
    expect(screen.getByText(/ExoShelf doesn’t know the finishing date/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(1);
    expect(hardcoverRebuildApplyMock).not.toHaveBeenCalled();
  });

  it("offers Apply when only statuses are missing and never fabricates dates", async () => {
    const user = userEvent.setup();
    hardcoverRebuildPreviewMock.mockResolvedValueOnce({
      ...PREVIEW,
      items: [{ ...PREVIEW.items[0]!, positionProposal: null, positionSkipReason: "No position." }],
      totals: {
        addEntry: 0,
        fillBlankStatus: 1,
        preserved: 1,
        excluded: 0,
        exceptions: 0,
        positions: 0,
      },
    });
    render(<HardcoverRebuildDialog status={SIGNED_IN} />);

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect(
      await screen.findByText("ExoShelf can restore the missing statuses below."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(1);
    expect(hardcoverRebuildApplyMock).not.toHaveBeenCalled();
  });

  it("applies the whole summary once and reports completed, skipped and failed", async () => {
    const user = userEvent.setup();
    render(<HardcoverRebuildDialog status={SIGNED_IN} />);
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    await user.click(await screen.findByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(hardcoverRebuildApplyMock).toHaveBeenCalledWith({ previewId: PREVIEW_ID }),
    );
    expect(hardcoverRebuildApplyMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Completed: 1")).toBeInTheDocument();
    expect(screen.getByText("Skipped: 1")).toBeInTheDocument();
    expect(screen.getByText("Failed: 0")).toBeInTheDocument();
    expect(screen.getByText("Position", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Reading status", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("The position was filled on Hardcover.")).toBeInTheDocument();
    expect(screen.getByText("This book changed since the comparison.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it("offers a retry for outstanding approved changes only", async () => {
    const user = userEvent.setup();
    hardcoverRebuildApplyMock
      .mockResolvedValueOnce(
        applyResult({
          completed: 0,
          failed: 1,
          skipped: 0,
          outcomes: [
            {
              hardcoverBookId: 101,
              titles: ["Mid-book"],
              change: "position",
              outcome: "failed",
              reason: "Hardcover couldn’t save this position.",
            },
          ],
          retryAvailable: true,
        }),
      )
      .mockResolvedValueOnce(applyResult());
    render(<HardcoverRebuildDialog status={SIGNED_IN} />);
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
    await user.click(await screen.findByRole("button", { name: "Apply" }));

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("Failed: 1")).toBeInTheDocument();

    await user.click(retry);

    await waitFor(() =>
      expect(hardcoverRebuildApplyMock).toHaveBeenNthCalledWith(2, {
        previewId: PREVIEW_ID,
      }),
    );
    expect(await screen.findByText("Completed: 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("shows an apply failure without losing the close action", async () => {
    const user = userEvent.setup();
    hardcoverRebuildApplyMock.mockRejectedValueOnce(
      new Error("Your Hardcover account changed. Compare again."),
    );
    render(<HardcoverRebuildDialog status={SIGNED_IN} />);
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    await user.click(await screen.findByRole("button", { name: "Apply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/account changed/i);
    expect(screen.getByTestId("hardcover-rebuild-close")).toBeInTheDocument();
  });
});
