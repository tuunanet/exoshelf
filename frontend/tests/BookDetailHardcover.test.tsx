import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { BookDetail } from "@/components/books/BookDetail";
import { HardcoverMatchPanel } from "@/components/books/hardcover/HardcoverMatchPanel";
import { AppStateProvider } from "@/state/AppStateProvider";
import { HardcoverProvider } from "@/state/HardcoverProvider";
import { LibraryDataProvider } from "@/state/LibraryDataProvider";
import type { HardcoverStatus } from "@/lib/bridge";
import type { HardcoverMatchController } from "@/hooks/useHardcoverMatch";
import type { HardcoverCandidate, HardcoverMatchState } from "../../electron/shared/hardcoverMatch";
import { makeBook } from "./factories";
import { makeHardcoverStatus } from "./factories";
import {
  emitBridgeEvent,
  hardcoverAcceptMatchMock,
  hardcoverMatchBookMock,
  hardcoverPasteLinkMock,
  hardcoverReadUserBookMock,
  hardcoverSearchBooksMock,
  hardcoverStatusMock,
  invokeMock,
  mockInvoke,
} from "./mocks/bridge";

const BOOK_UID = "0123456789abcdef0123456789abcdef";

const OFF: HardcoverStatus = makeHardcoverStatus();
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

const NO_MATCH: HardcoverMatchState = { match: null, missCheckedAt: null, userBook: null };

const MATCHED: HardcoverMatchState = {
  match: {
    editionId: 55,
    coverPath: null,
    facts: {
      hardcoverBookId: 501,
      slug: "a-minimal-book",
      title: "A Minimal Book",
      authors: ["Ada Lovelace"],
      year: 1843,
      series: null,
      genres: ["Computing"],
      rating: 4.5,
      ratingsCount: 9218,
      edition: null,
      editions: [],
    },
  },
  missCheckedAt: null,
  userBook: { rating: 4, status: "reading" },
};

const SUGGESTION: HardcoverCandidate = {
  hardcoverBookId: 101,
  title: "A Minimal Book",
  author: "Ada Lovelace",
  year: 1843,
  coverPath: null,
};

const SEARCH_HIT: HardcoverCandidate = {
  hardcoverBookId: 202,
  title: "A Minimal Book: The Search Hit",
  author: "Ada Lovelace",
  year: 1844,
  coverPath: null,
};

function renderDetail(
  hardcover: HardcoverStatus,
  matchState: HardcoverMatchState = NO_MATCH,
  extraResponses: Record<string, unknown> = {},
) {
  hardcoverStatusMock.mockResolvedValue(hardcover);
  mockInvoke({
    get_library_stats: { bookCount: 1, collectionCount: 0 },
    list_books: [makeBook()],
    get_provider_match_state: matchState,
    list_collections: [],
    ...extraResponses,
  });
  return render(
    <AppStateProvider
      initialState={{
        view: "detail",
        section: { kind: "smart", id: "all-books" },
        selectedBookId: 1,
        libraryQuery: "",
      }}
    >
      <HardcoverProvider>
        <LibraryDataProvider>
          <BookDetail />
        </LibraryDataProvider>
      </HardcoverProvider>
    </AppStateProvider>,
  );
}

describe("BookDetail Hardcover matching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hardcoverMatchBookMock.mockResolvedValue({ outcome: "not-found" });
    hardcoverSearchBooksMock.mockResolvedValue({ candidates: [] });
    hardcoverAcceptMatchMock.mockResolvedValue({});
    hardcoverPasteLinkMock.mockResolvedValue({});
    hardcoverReadUserBookMock.mockResolvedValue(null);
  });

  it("matches on open with the book's ISBN when signed in", async () => {
    renderDetail(SIGNED_IN);

    await waitFor(() => {
      expect(hardcoverMatchBookMock).toHaveBeenCalledWith({
        bookUid: BOOK_UID,
        isbn: "978-3-16-148410-0",
        title: "A Minimal Book",
        author: "Ada Lovelace",
      });
    });
  });

  it("does not match while Hardcover is off", async () => {
    renderDetail(OFF);

    await screen.findByTestId("detail-title");
    await waitFor(() => expect(hardcoverStatusMock).toHaveBeenCalled());
    expect(invokeMock).not.toHaveBeenCalledWith("get_provider_match_state", expect.anything());
    expect(hardcoverMatchBookMock).not.toHaveBeenCalled();
  });

  it("does not match while Hardcover is on but signed out", async () => {
    renderDetail(ON_SIGNED_OUT);

    await screen.findByTestId("detail-title");
    await waitFor(() => expect(hardcoverStatusMock).toHaveBeenCalled());
    expect(invokeMock).not.toHaveBeenCalledWith("get_provider_match_state", expect.anything());
    expect(hardcoverMatchBookMock).not.toHaveBeenCalled();
  });

  it("shows suggestion cards and accepts one", async () => {
    hardcoverMatchBookMock.mockResolvedValue({
      outcome: "suggestions",
      candidates: [SUGGESTION],
    });
    renderDetail(SIGNED_IN);

    const card = await screen.findByTestId("hardcover-candidate-101");
    expect(card).toHaveTextContent("A Minimal Book");
    expect(card).toHaveTextContent("Ada Lovelace");
    expect(card).toHaveTextContent("1843");

    await userEvent.click(screen.getByTestId("hardcover-accept-101"));
    await waitFor(() => {
      expect(hardcoverAcceptMatchMock).toHaveBeenCalledWith({
        bookUid: BOOK_UID,
        hardcoverBookId: 101,
      });
    });
  });

  it("searches by title and author, then accepts a picked result", async () => {
    hardcoverSearchBooksMock.mockResolvedValue({ candidates: [SEARCH_HIT] });
    renderDetail(SIGNED_IN);

    await screen.findByTestId("hardcover-not-found");

    const title = screen.getByTestId("hardcover-search-title");
    await userEvent.clear(title);
    await userEvent.type(title, "A Minimal Book");
    const author = screen.getByTestId("hardcover-search-author");
    await userEvent.clear(author);
    await userEvent.type(author, "Ada Lovelace");
    await userEvent.click(screen.getByTestId("hardcover-search-submit"));

    await waitFor(() => {
      expect(hardcoverSearchBooksMock).toHaveBeenCalledWith({
        title: "A Minimal Book",
        author: "Ada Lovelace",
      });
    });
    expect(await screen.findByTestId("hardcover-candidate-202")).toHaveTextContent(
      "The Search Hit",
    );

    await userEvent.click(screen.getByTestId("hardcover-accept-202"));
    await waitFor(() => {
      expect(hardcoverAcceptMatchMock).toHaveBeenCalledWith({
        bookUid: BOOK_UID,
        hardcoverBookId: 202,
      });
    });
  });

  it("keeps the not-found result when hardcover-changed arrives afterwards", async () => {
    renderDetail(SIGNED_IN);

    await screen.findByTestId("hardcover-not-found");
    emitBridgeEvent("hardcover-changed", { bookUid: BOOK_UID });

    await waitFor(() => expect(screen.getByTestId("hardcover-not-found")).toBeInTheDocument());
  });

  it("shows a network error with Try again instead of nothing found", async () => {
    hardcoverMatchBookMock.mockRejectedValueOnce(new Error("Hardcover request failed (503)"));
    renderDetail(SIGNED_IN);

    const error = await screen.findByTestId("hardcover-match-error");
    expect(error).toHaveTextContent("Couldn't reach Hardcover");
    expect(screen.queryByTestId("hardcover-not-found")).not.toBeInTheDocument();

    hardcoverMatchBookMock.mockResolvedValueOnce({
      outcome: "suggestions",
      candidates: [SUGGESTION],
    });
    await userEvent.click(screen.getByTestId("hardcover-match-retry"));
    expect(await screen.findByTestId("hardcover-candidate-101")).toBeInTheDocument();
  });

  it("pastes a link and shows an inline error for a bad one", async () => {
    hardcoverPasteLinkMock.mockRejectedValueOnce(
      new Error("That doesn't look like a Hardcover link."),
    );
    renderDetail(SIGNED_IN);

    await screen.findByTestId("hardcover-not-found");
    const input = screen.getByTestId("hardcover-paste-url");
    await userEvent.type(input, "https://example.com/not-hardcover");
    await userEvent.click(screen.getByTestId("hardcover-paste-submit"));

    expect(await screen.findByTestId("hardcover-paste-error")).toHaveTextContent(
      "doesn't look like a Hardcover link",
    );

    hardcoverPasteLinkMock.mockResolvedValueOnce({});
    await userEvent.clear(input);
    await userEvent.type(input, "https://hardcover.app/books/a-minimal-book");
    await userEvent.click(screen.getByTestId("hardcover-paste-submit"));

    await waitFor(() => {
      expect(hardcoverPasteLinkMock).toHaveBeenLastCalledWith({
        bookUid: BOOK_UID,
        url: "https://hardcover.app/books/a-minimal-book",
      });
    });
  });

  it("shows the section when matched and reads the reader's user book once", async () => {
    renderDetail(SIGNED_IN, MATCHED);

    expect(await screen.findByTestId("hardcover-section")).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-match-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("hardcover-section-status-select")).toHaveValue("reading");
    await waitFor(() => {
      expect(hardcoverReadUserBookMock).toHaveBeenCalledWith({
        bookUid: BOOK_UID,
        hardcoverBookId: 501,
      });
    });
  });

  it("offers no status picker on an unmatched book", async () => {
    renderDetail(SIGNED_IN);

    expect(await screen.findByTestId("hardcover-match-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hardcover-section-status-select")).not.toBeInTheDocument();
  });

  it("returns to the match panel when the match disappears after unlink", async () => {
    renderDetail(SIGNED_IN, MATCHED);

    await screen.findByTestId("hardcover-surface");

    mockInvoke({
      get_library_stats: { bookCount: 1, collectionCount: 0 },
      list_books: [makeBook()],
      get_provider_match_state: {
        match: null,
        missCheckedAt: "2026-12-10T00:00:00Z",
        userBook: null,
      },
      list_collections: [],
    });
    emitBridgeEvent("hardcover-changed", { bookUid: BOOK_UID });

    expect(await screen.findByTestId("hardcover-match-panel")).toBeInTheDocument();
  });

  it("shows manual match controls with Cancel in change mode", async () => {
    const onCancel = vi.fn();
    const controller: HardcoverMatchController = {
      state: MATCHED,
      matching: false,
      outcome: null,
      error: null,
      refresh: vi.fn(async () => null),
      retry: vi.fn(async () => {}),
      search: vi.fn(async () => []),
      accept: vi.fn(async () => {}),
      paste: vi.fn(async () => {}),
    };

    render(
      <HardcoverMatchPanel
        book={makeBook()}
        match={controller}
        changing
        onCancelChange={onCancel}
        onAccepted={() => {}}
      />,
    );

    expect(screen.getByText("Change Hardcover match")).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-search-form")).toBeInTheDocument();
    expect(screen.getByTestId("hardcover-paste-form")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("hardcover-match-cancel"));
    expect(onCancel).toHaveBeenCalled();
  });
});
