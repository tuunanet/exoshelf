import { beforeEach, describe, expect, it } from "vite-plus/test";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppStateProvider } from "@/state/AppStateProvider";
import { HardcoverContext, type HardcoverContextValue } from "@/state/hardcoverState";
import { HardcoverRecoveryProvider } from "@/state/HardcoverRecoveryProvider";
import { HardcoverRebuildDialog } from "@/components/settings/HardcoverRebuildDialog";
import type {
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "../../electron/shared/hardcoverRebuild";
import { makeHardcoverStatus } from "./factories";
import { hardcoverRebuildPreviewMock, installExoShelfMock } from "./mocks/bridge";

const PREVIEW_ID = "123e4567-e89b-42d3-a456-426614174000";
const STATUS = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  verifiedAccountId: 202,
  accountId: 101,
});

function previewItem(bookId: number, action: HardcoverRebuildItem["action"]): HardcoverRebuildItem {
  return {
    hardcoverBookId: bookId,
    bookUids: [bookId.toString().padStart(32, "a")],
    titles: [`Book ${bookId}`],
    action,
    proposedStatus: action === "preserve" || action === "exclude" ? null : "Currently Reading",
    destination: "missing",
    editionId: null,
    localProgressPercent: null,
    destinationEditionId: null,
    blankFields: [],
    readState: "populated-position",
    evidence: [],
    preservedValues: [],
    statusProposal: null,
    positionProposal: null,
    datedReadIds: [],
    exclusionReason: null,
    positionSkipReason: null,
  };
}

async function openDialog(preview: HardcoverRebuildPreview) {
  hardcoverRebuildPreviewMock.mockResolvedValue(preview);
  const context: HardcoverContextValue = {
    status: STATUS,
    setStatus: () => undefined,
    refresh: async () => undefined,
  };
  render(
    <AppStateProvider>
      <HardcoverContext.Provider value={context}>
        <HardcoverRecoveryProvider>
          <HardcoverRebuildDialog status={STATUS} />
        </HardcoverRecoveryProvider>
      </HardcoverContext.Provider>
    </AppStateProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByTestId("hardcover-rebuild-open"));
  await screen.findByTestId("hardcover-rebuild-destination");
  return user;
}

function totals(preserved: number, addEntry: number): HardcoverRebuildPreview["totals"] {
  return {
    addEntry,
    fillBlankStatus: 0,
    preserved,
    excluded: 0,
    exceptions: 0,
    positions: 0,
  };
}

describe("HardcoverRebuildDialog grouped list", () => {
  beforeEach(() => {
    installExoShelfMock();
  });

  it("lists missing books first and collapses the unchanged group", async () => {
    await openDialog({
      previewId: PREVIEW_ID,
      destination: { accountId: 202, username: "Elsewhere" },
      identityEpoch: 7,
      items: [
        previewItem(1, "preserve"),
        previewItem(2, "preserve"),
        previewItem(3, "add-entry"),
        previewItem(4, "add-entry"),
      ],
      exceptions: [],
      totals: totals(2, 2),
      limitations: [],
    });
    const missing = screen.getByRole("region", { name: "Missing from Hardcover" });
    const unchanged = screen.getByTestId("hardcover-rebuild-unchanged");
    expect(unchanged).toHaveTextContent("Unchanged (2)");
    expect(unchanged).not.toHaveAttribute("open");
    expect(screen.queryByText("Book 1")).not.toBeInTheDocument();
    const precedes = (first: Element, second: Element): boolean =>
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(precedes(missing, unchanged)).toBe(true);
    expect(screen.getByText("Book 3")).toBeInTheDocument();
  });

  it("stays responsive with a 1000-book comparison", async () => {
    const items: HardcoverRebuildItem[] = [];
    for (let id = 1; id <= 900; id += 1) items.push(previewItem(id, "preserve"));
    for (let id = 901; id <= 1000; id += 1) items.push(previewItem(id, "add-entry"));
    await openDialog({
      previewId: PREVIEW_ID,
      destination: { accountId: 202, username: "Elsewhere" },
      identityEpoch: 7,
      items,
      exceptions: [],
      totals: totals(900, 100),
      limitations: [],
    });
    await waitFor(() =>
      expect(screen.getByTestId("hardcover-rebuild-unchanged")).toHaveTextContent(
        "Unchanged (900)",
      ),
    );
    expect(screen.getByText("Book 1000")).toBeInTheDocument();
  });
});
