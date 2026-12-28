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
      statusProposal: { userBookId: null, statusId: 2 },
      positionProposal: null,
      positionSkipReason: null,
      datedReadIds: [],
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
      statusProposal: null,
      positionProposal: null,
      positionSkipReason: null,
      datedReadIds: [],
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
  totals: {
    addEntry: 1,
    fillBlankStatus: 0,
    preserved: 1,
    excluded: 0,
    exceptions: 2,
    positions: 0,
  },
  limitations: ["Example limitation", "Another limitation"],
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

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect(await screen.findByTestId("hardcover-rebuild-destination")).toHaveTextContent(
      "Elsewhere (#202)",
    );
    expect(screen.getByRole("heading", { name: "Hardcover comparison" })).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent(
      "Suggested additions: 1",
    );
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent("Unchanged: 1");
    expect(screen.getByTestId("hardcover-rebuild-totals")).toHaveTextContent("Things to check: 2");
    expect(screen.getByText("Mixed evidence")).toBeInTheDocument();
    expect(screen.getByText(/Local progress 60%/)).toBeInTheDocument();
    expect(screen.getByText(/Cached status Did Not Finish/)).toBeInTheDocument();
    expect(screen.queryByText("Suggested status: Read", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText(/Destination lookup failed: fixture unavailable/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Missing from Hardcover" })).toBeInTheDocument();
    expect(screen.getByText("Reading progress: Not checked", { exact: true })).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-rebuild-unchanged")).not.toHaveAttribute("open");
    expect(screen.getByText("Unchanged (1)")).toBeInTheDocument();
    await user.click(screen.getByText("Unchanged (1)"));
    expect(screen.getByText(/position: 0 pages/)).toBeInTheDocument();
    expect(screen.getByText("Reading progress: Saved", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Couldn’t check Hardcover", { exact: true })).toBeInTheDocument();
    expect(
      screen.queryByText(/not-checked|populated-position|lookup-failed/),
    ).not.toBeInTheDocument();
    expect(screen.getByText("ExoShelf can add the missing entries below.")).toBeInTheDocument();
    expect(screen.getByText(/only for this comparison/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(1);
    expect(hardcoverRebuildPreviewMock).toHaveBeenCalledWith({});
    expect(invokeMock).not.toHaveBeenCalled();

    await user.click(screen.getByText("What does this comparison include?"));
    expect(screen.getByText(/Example limitation/)).toBeInTheDocument();
    expect(screen.getByText(/Another limitation/)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Compare using statuses from account #101" }),
    );
    await waitFor(() =>
      expect(hardcoverRebuildPreviewMock).toHaveBeenCalledWith({ confirmedSourceAccountId: 101 }),
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each(["close", "x", "escape", "backdrop"] as const)(
    "closes the preview without confirmation through %s",
    async (mechanism) => {
      const user = userEvent.setup();
      renderDialog();
      await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
      expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();

      if (mechanism === "close") {
        await user.click(screen.getByTestId("hardcover-rebuild-close"));
      } else if (mechanism === "x") {
        // The footer Close and the X share the name "Close"; the X renders after children.
        const closeButtons = screen.getAllByRole("button", { name: "Close" });
        expect(closeButtons).toHaveLength(2);
        await user.click(closeButtons[1]!);
      } else if (mechanism === "escape") {
        await user.keyboard("{Escape}");
      } else {
        // Modal mode makes the page behind inert; a real backdrop press lands on the
        // overlay, which inherits pointer-events: none, so click it with that check off.
        const overlay = document.querySelector('[data-slot="dialog-overlay"]');
        expect(overlay).not.toBeNull();
        const backdropUser = userEvent.setup({ pointerEventsCheck: 0 });
        await backdropUser.click(overlay as HTMLElement);
      }

      await waitFor(() =>
        expect(hardcoverRebuildCancelMock).toHaveBeenCalledWith({ previewId: PREVIEW_ID }),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole("dialog", { name: /sure/i })).not.toBeInTheDocument();
      expect(invokeMock).not.toHaveBeenCalled();
    },
  );

  it("opens as a modal above settings and restores the page when closed", async () => {
    const user = userEvent.setup();
    render(
      <div data-testid="hardcover-settings">
        <HardcoverRebuildDialog status={SIGNED_IN} />
      </div>,
    );
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
    expect(await screen.findByTestId("hardcover-rebuild-dialog")).toBeInTheDocument();

    // Modal mode: Radix marks the page behind inert and restores it on close.
    expect(document.body.style.pointerEvents).toBe("none");

    await user.click(screen.getByTestId("hardcover-rebuild-close"));

    await waitFor(() =>
      expect(screen.queryByTestId("hardcover-rebuild-dialog")).not.toBeInTheDocument(),
    );
    expect(document.body.style.pointerEvents).toBe("");
  });

  it("describes the read-only comparison while books load", async () => {
    const user = userEvent.setup();
    hardcoverRebuildPreviewMock.mockReturnValueOnce(new Promise<HardcoverRebuildPreview>(() => {}));
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect(
      screen.getByRole("dialog", { name: "Hardcover comparison" }),
    ).toHaveAccessibleDescription("This comparison won’t change either library.");
    expect(screen.getByRole("status")).toHaveTextContent("Comparing books…");
  });

  it("keeps the centered modal contract instead of a settings-anchored panel", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
    const content = await screen.findByTestId("hardcover-rebuild-dialog");

    // jsdom has no layout, so placement is pinned as the structural contract of
    // the shared dialog primitive; the UAT defect was a left-anchored override.
    expect(content).toHaveClass("left-1/2", "-translate-x-1/2", "-translate-y-1/2");
    expect(content).not.toHaveClass("left-4", "translate-x-0");
    expect(content).toHaveClass("sm:max-w-[640px]");
  });

  it.each(["account", "sign-out", "switch-off", "binding"] as const)(
    "invalidates a visible preview on %s",
    async (change) => {
      const user = userEvent.setup();
      const view = renderDialog();
      await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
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
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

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
      totals: {
        addEntry: 0,
        fillBlankStatus: 0,
        preserved: 0,
        excluded: 2,
        exceptions: 1,
        positions: 0,
      },
      exceptions: [PREVIEW.exceptions[0]!],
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

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect((await screen.findByText("Unchecked record")).closest("li")).toHaveTextContent(
      "Hardcover: Not checked",
    );
    expect(screen.getByText("Failed lookup record").closest("li")).toHaveTextContent(
      "Hardcover: Couldn’t check",
    );
    expect(screen.getByText(/See Things to check/)).toBeInTheDocument();
    expect(
      screen.queryByText(/Nothing needs updating|only for this comparison/),
    ).not.toBeInTheDocument();
  });

  it("orders content: destination, totals, books, exceptions, then limitations", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    const destination = await screen.findByTestId("hardcover-rebuild-destination");
    const totals = screen.getByTestId("hardcover-rebuild-totals");
    const books = screen.getByRole("region", { name: "Missing from Hardcover" });
    const exceptions = screen.getByRole("region", { name: "Things to check" });
    const limitations = screen.getByTestId("hardcover-rebuild-limitations");

    const precedes = (first: Element, second: Element): boolean =>
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(precedes(destination, totals)).toBe(true);
    expect(precedes(totals, books)).toBe(true);
    expect(precedes(books, exceptions)).toBe(true);
    expect(precedes(exceptions, limitations)).toBe(true);
  });

  it("collapses detailed limitations by default and expands them on demand", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    // jsdom skips the UA stylesheet that hides collapsed details content, so the
    // collapsed contract is the open attribute; Chromium visibility is in the E2E.
    const details = await screen.findByTestId("hardcover-rebuild-limitations");
    expect(details).not.toHaveAttribute("open");
    expect(screen.getByText("What does this comparison include?")).toBeInTheDocument();

    await user.click(screen.getByText("What does this comparison include?"));

    expect(details).toHaveAttribute("open");
    expect(screen.getByText(/Example limitation/)).toBeInTheDocument();
    expect(screen.getByText(/Another limitation/)).toBeInTheDocument();
  });

  it.each(["preserve", "fill-blank-status"] as const)(
    "explains the next step for %s alone",
    async (action) => {
      const user = userEvent.setup();
      const clean = action === "preserve";
      hardcoverRebuildPreviewMock.mockResolvedValueOnce({
        ...PREVIEW,
        items: [
          {
            ...PREVIEW.items[1]!,
            action,
            blankFields: clean ? [] : ["status"],
            preservedValues: [],
          },
        ],
        exceptions: [],
        totals: {
          addEntry: 0,
          fillBlankStatus: clean ? 0 : 1,
          preserved: clean ? 1 : 0,
          excluded: 0,
          exceptions: 0,
          positions: 0,
        },
      });
      renderDialog();
      await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
      expect(
        await screen.findByText(
          clean
            ? "Nothing needs updating for the books we compared."
            : "ExoShelf can restore the missing statuses below.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(clean ? "Unchanged (1)" : "Missing reading status"),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          clean
            ? "ExoShelf can restore the missing statuses below."
            : "Nothing needs updating for the books we compared.",
        ),
      ).not.toBeInTheDocument();
    },
  );

  it.each([0, 1])(
    "explains how to compare books when none qualify and %i were skipped",
    async (excluded) => {
      const user = userEvent.setup();
      hardcoverRebuildPreviewMock.mockResolvedValueOnce({
        ...PREVIEW,
        items: excluded
          ? [
              {
                ...PREVIEW.items[0]!,
                action: "exclude",
                destination: "not-checked",
                proposedStatus: null,
                exclusionReason: "No progress saved.",
              },
            ]
          : [],
        exceptions: [],
        totals: {
          addEntry: 0,
          fillBlankStatus: 0,
          preserved: 0,
          excluded,
          exceptions: 0,
          positions: 0,
        },
      });
      renderDialog();
      await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));
      expect(await screen.findByText("No books to compare")).toBeInTheDocument();
      expect(
        screen.getByText(/Hardcover match and saved reading progress on this device/),
      ).toBeInTheDocument();
      expect(screen.getByText("Suggested additions: 0")).toBeInTheDocument();
      expect(screen.getByText("Missing statuses: 0")).toBeInTheDocument();
      expect(screen.getByText("Unchanged: 0")).toBeInTheDocument();
      expect(screen.getByText(`Skipped: ${excluded}`)).toBeInTheDocument();
      expect(screen.queryByText(/Nothing needs updating/)).not.toBeInTheDocument();
      if (excluded) {
        expect(screen.getByText("No progress saved.")).toBeInTheDocument();
      }
    },
  );

  it("shows a preview failure without offering an apply action", async () => {
    const user = userEvent.setup();
    hardcoverRebuildPreviewMock.mockRejectedValueOnce(new Error("Destination unverified"));
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Compare with Hardcover" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Destination unverified");
    expect(screen.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("hardcover-rebuild-close")).toBeInTheDocument();
  });
});
