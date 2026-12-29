import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverSection } from "@/components/books/hardcover/HardcoverSection";
import type {
  HardcoverEditionFacts,
  HardcoverMatchState,
} from "../../electron/shared/hardcoverMatch";
import { HardcoverContext } from "@/state/hardcoverState";
import { makeBook, makeHardcoverStatus } from "./factories";
import { coverUrlFor, invokeMock, mockInvoke } from "./mocks/bridge";

const BOOK_UID = "0123456789abcdef0123456789abcdef";

function makeEdition(overrides: Partial<HardcoverEditionFacts> = {}): HardcoverEditionFacts {
  return {
    id: 101,
    format: "Hardcover",
    pages: 416,
    publisher: "Ace",
    isbn13: "9780441013593",
    isbn10: "0441013597",
    releaseYear: 2005,
    ...overrides,
  };
}

function makeState(overrides: Partial<HardcoverMatchState> = {}): HardcoverMatchState {
  const edition = makeEdition();
  const paperback = makeEdition({
    id: 202,
    format: "Paperback",
    pages: 384,
    publisher: "Ace Trade",
    isbn13: "9780441014019",
    isbn10: null,
  });
  return {
    match: {
      editionId: edition.id,
      coverPath: "/home/reader/.local/share/exoshelf/covers/cover.jpg",
      facts: {
        hardcoverBookId: 4471,
        slug: "dune",
        title: "Dune",
        authors: ["Frank Herbert"],
        year: 1965,
        series: { name: "Dune", position: "1" },
        genres: ["Science Fiction", "Adventure"],
        rating: 4.5,
        ratingsCount: 9218,
        edition,
        editions: [edition, paperback],
      },
    },
    missCheckedAt: null,
    userBook: { rating: 4.5, status: "reading" },
    ...overrides,
  };
}

const signedIn = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  accountId: 101,
  verifiedAccountId: 101,
});

function renderSection(
  state: HardcoverMatchState = makeState(),
  onChangeMatch = vi.fn(),
  status = signedIn,
) {
  return render(
    <HardcoverContext.Provider value={{ status, setStatus: vi.fn(), refresh: vi.fn() }}>
      <HardcoverSection
        book={makeBook()}
        state={state}
        onChangeMatch={onChangeMatch}
        onFinish={vi.fn()}
      />
    </HardcoverContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
});

describe("HardcoverSection", () => {
  it.each([
    [null, "Syncing is paused until you choose your sync preferences."],
    ["paused", "Automatic syncing is off by your choice."],
    ["future_only", "New reading progress syncs to this account."],
  ] as const)("explains the current account’s sync choice: %s", async (choice, message) => {
    renderSection(makeState(), vi.fn(), {
      ...signedIn,
      verifiedAccountId: 202,
      writeHold: "different_account",
      syncChoice: choice && { accountId: 202, choice, consentedAt: "2026-01-01T00:00:00Z" },
    });
    await userEvent.click(screen.getByTestId("hardcover-section-sync-toggle"));
    expect(screen.getByTestId("hardcover-section-sync")).toHaveTextContent(message);
  });

  it("renders the matched book's rows from the cached facts", async () => {
    const user = userEvent.setup();
    renderSection();

    expect(screen.getByTestId("hardcover-section-title")).toHaveTextContent("Dune");
    const author = screen.getByTestId("hardcover-section-author");
    expect(author).toHaveTextContent("Frank Herbert");
    expect(author).toHaveTextContent("1965");
    const series = screen.getByTestId("hardcover-section-series");
    expect(series).toHaveTextContent("Dune");
    expect(series).toHaveTextContent("1");
    expect(screen.getByTestId("hardcover-section-genres")).toHaveTextContent(
      "Science Fiction, Adventure",
    );
    const rating = screen.getByTestId("hardcover-section-rating");
    expect(rating).toHaveTextContent("Hardcover rating 4.5");
    expect(rating).toHaveTextContent("9,218 ratings");
    const edition = screen.getByTestId("hardcover-section-edition");
    expect(edition).toHaveTextContent("Hardcover");
    expect(edition).toHaveTextContent("416 pages");
    expect(edition).toHaveTextContent("Ace");
    expect(edition).toHaveTextContent("9780441013593");
    expect(screen.getByTestId("hardcover-section-reader-rating")).toHaveTextContent("4.5 out of 5");
    expect(screen.getByTestId("hardcover-section-status-select")).toHaveValue("reading");
    expect(screen.queryByTestId("hardcover-section-sync")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("hardcover-section-sync-toggle"));
    expect(screen.getByTestId("hardcover-section-sync")).toHaveTextContent(
      "Reading progress syncs to Hardcover from this device.",
    );
  });

  it("renders the cover through the local artwork cache, never a network URL", () => {
    const state = makeState();
    const { container } = renderSection(state);
    const coverPath = state.match?.coverPath ?? "";
    const cover = screen.getByTestId("hardcover-section-cover");
    const image = cover.querySelector("img");

    expect(image?.getAttribute("src")).toBe(coverUrlFor(coverPath));
    const sources = Array.from(container.querySelectorAll("img")).map(
      (element) => element.getAttribute("src") ?? "",
    );
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every((src) => src.startsWith("exoshelf://cover/"))).toBe(true);
  });

  it("falls back to the title initial when the match has no cover file", () => {
    renderSection(
      makeState({
        match: {
          editionId: 101,
          coverPath: null,
          facts: makeState().match!.facts,
        },
      }),
    );

    const cover = screen.getByTestId("hardcover-section-cover");
    expect(cover.querySelector("img")).toBeNull();
    expect(cover).toHaveTextContent("D");
  });

  it("switches the matched edition through the sidecar", async () => {
    const user = userEvent.setup();
    mockInvoke({ set_provider_match_edition: makeState() });
    renderSection();

    const select = screen.getByTestId("hardcover-section-edition-select");
    expect(within(select).getAllByRole("option")).toHaveLength(2);

    await user.selectOptions(select, "202");

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_provider_match_edition", {
        bookUid: BOOK_UID,
        provider: "hardcover",
        editionId: 202,
      }),
    );
  });

  it("shows the local PDF page count once the sidecar resolves it", async () => {
    mockInvoke({ count_book_pages: { pageCount: 288 } });
    render(
      <HardcoverSection
        book={makeBook({ format: "pdf", path: "/tmp/library/dune.pdf" })}
        state={makeState()}
        onChangeMatch={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("hardcover-section-file-pages")).toHaveTextContent(
      "Your file: 288 pages",
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("count_book_pages", { bookUid: BOOK_UID }),
    );
  });

  it("does not ask for a page count for an EPUB", () => {
    renderSection();

    expect(invokeMock).not.toHaveBeenCalledWith("count_book_pages", expect.anything());
    expect(screen.queryByTestId("hardcover-section-file-pages")).not.toBeInTheDocument();
  });

  it("hides the PDF row when the page count does not resolve", async () => {
    mockInvoke({ count_book_pages: null });
    render(
      <HardcoverSection
        book={makeBook({ format: "pdf", path: "/tmp/library/dune.pdf" })}
        state={makeState()}
        onChangeMatch={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("count_book_pages", { bookUid: BOOK_UID }),
    );
    expect(screen.queryByTestId("hardcover-section-file-pages")).not.toBeInTheDocument();
  });

  it("says honestly when the reader has not rated or added the book", async () => {
    const user = userEvent.setup();
    renderSection(makeState({ userBook: null }));

    expect(screen.getByTestId("hardcover-section-reader-rating")).toHaveTextContent("Not rated");
    expect(screen.getByTestId("hardcover-section-status-select")).toHaveValue("");
    await user.click(screen.getByTestId("hardcover-section-sync-toggle"));
    expect(screen.getByTestId("hardcover-section-sync")).toHaveTextContent(
      "Reading progress syncs to Hardcover from this device.",
    );
  });

  it("opens the stable Hardcover URL in the system browser", () => {
    renderSection();

    const link = screen.getByTestId("hardcover-open");
    expect(link).toHaveAttribute("href", "https://hardcover.app/id/book/4471");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
  });

  it("asks the parent to change the match", async () => {
    const user = userEvent.setup();
    const onChangeMatch = vi.fn();
    renderSection(makeState(), onChangeMatch);

    await user.click(screen.getByTestId("hardcover-change-match"));

    expect(onChangeMatch).toHaveBeenCalledOnce();
  });

  it("unlinks only after the confirmation dialog", async () => {
    const user = userEvent.setup();
    mockInvoke({ unlink_provider_book: true });
    renderSection();

    await user.click(screen.getByTestId("hardcover-unlink"));
    expect(await screen.findByTestId("hardcover-unlink-dialog")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("unlink_provider_book", expect.anything());

    await user.click(screen.getByTestId("hardcover-unlink-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("hardcover-unlink-dialog")).not.toBeInTheDocument(),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("unlink_provider_book", expect.anything());

    await user.click(screen.getByTestId("hardcover-unlink"));
    await user.click(await screen.findByTestId("hardcover-unlink-confirm"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("unlink_provider_book", {
        bookUid: BOOK_UID,
        provider: "hardcover",
      }),
    );
  });

  it("renders nothing without a match", () => {
    const { container } = renderSection({ match: null, missCheckedAt: null, userBook: null });

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the Hardcover position and offers Go there when it differs", async () => {
    const user = userEvent.setup();
    mockInvoke({ move_to_provider_position: null });
    render(
      <HardcoverSection
        book={makeBook({ progressPercent: 30 })}
        state={makeState({
          userBook: {
            rating: 4.5,
            status: "reading",
            progressPages: 40,
            editionId: 101,
          },
        })}
        onChangeMatch={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    expect(screen.getByTestId("hardcover-section-position")).toHaveTextContent("Page 40 of 416");
    await user.click(screen.getByTestId("hardcover-go-there"));

    expect(invokeMock).toHaveBeenCalledWith("move_to_provider_position", {
      bookUid: BOOK_UID,
      provider: "hardcover",
      progressPercent: expect.closeTo((40 / 416) * 100, 5),
    });
  });

  it("hides Go there when the positions are within a page", () => {
    render(
      <HardcoverSection
        book={makeBook({ progressPercent: 10 })}
        state={makeState({
          userBook: {
            rating: 4.5,
            status: "reading",
            progressPages: 42,
            editionId: 101,
          },
        })}
        onChangeMatch={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    expect(screen.getByTestId("hardcover-section-position")).toHaveTextContent("Page 42 of 416");
    expect(screen.queryByTestId("hardcover-go-there")).not.toBeInTheDocument();
  });

  it("does not offer Go there when Hardcover's position is the last page", () => {
    render(
      <HardcoverSection
        book={makeBook({ progressPercent: 10 })}
        state={makeState({
          userBook: {
            rating: 4.5,
            status: "read",
            progressPages: 416,
            editionId: 101,
          },
        })}
        onChangeMatch={vi.fn()}
        onFinish={vi.fn()}
      />,
    );

    expect(screen.getByTestId("hardcover-section-position")).toHaveTextContent("Page 416 of 416");
    expect(screen.queryByTestId("hardcover-go-there")).not.toBeInTheDocument();
  });

  it("never renders a description, notes, or an owned flag", () => {
    renderSection();

    expect(screen.queryByText(/description/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/notes/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/owned/i)).not.toBeInTheDocument();
  });

  it("spells the dropped status Did Not Finish, whatever form arrives", () => {
    const slug = renderSection(makeState({ userBook: { rating: 4.5, status: "dropped" } }));
    const select = screen.getByTestId("hardcover-section-status-select");
    expect(select).toHaveValue("dropped");
    expect(within(select).getByRole("option", { selected: true })).toHaveTextContent(
      "Did Not Finish",
    );
    slug.unmount();

    renderSection(makeState({ userBook: { rating: 4.5, status: "Dropped" } }));
    expect(screen.getByTestId("hardcover-section-status-select")).toHaveValue("dropped");
    expect(screen.queryByText(/dropped/i)).not.toBeInTheDocument();
  });

  it("discloses that rating a book adds it to Want to Read", () => {
    renderSection();

    expect(screen.getByTestId("hardcover-rating-disclosure")).toHaveTextContent(/want to read/i);
  });
});
