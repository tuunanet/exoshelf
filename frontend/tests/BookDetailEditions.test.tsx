import { describe, expect, it } from "vite-plus/test";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { BookDetail } from "@/components/books/BookDetail";
import { AppStateProvider } from "@/state/AppStateProvider";
import { LibraryDataProvider } from "@/state/LibraryDataProvider";
import { makeBook, makeBookFile, makeProviderLink, makeReadingHistoryBook } from "./factories";
import { invokeMock, mockInvoke } from "./mocks/bridge";

function renderDetail(
  books: ReturnType<typeof makeBook>[] = [makeBook()],
  files = [makeBookFile()],
  extraResponses: Record<string, unknown> = {},
) {
  mockInvoke({
    get_library_stats: { bookCount: books.length, collectionCount: 0 },
    list_books: books,
    list_book_files: files,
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
      <LibraryDataProvider>
        <BookDetail />
      </LibraryDataProvider>
    </AppStateProvider>,
  );
}

describe("BookDetail editions", () => {
  it("links an existing book as another edition and explains that annotations stay", async () => {
    const historyBook = makeReadingHistoryBook({
      id: 41,
      title: "The Navigation Edition",
      author: "Grace Hopper",
      annotationCount: 2,
    });
    mockInvoke({
      get_library_stats: { bookCount: 1, collectionCount: 0 },
      list_books: [makeBook()],
      list_reading_history: [historyBook],
      link_book_edition: {
        sourceBookId: 41,
        targetBookId: 1,
        sourceBookUid: historyBook.bookUid,
        targetBookUid: "0123456789abcdef0123456789abcdef",
      },
    });

    render(
      <AppStateProvider
        initialState={{
          view: "detail",
          section: { kind: "smart", id: "all-books" },
          selectedBookId: 1,
          libraryQuery: "",
        }}
      >
        <LibraryDataProvider>
          <BookDetail />
        </LibraryDataProvider>
      </AppStateProvider>,
    );

    await screen.findByTestId("detail-title");
    await userEvent.click(screen.getByTestId("detail-link-edition"));

    const dialog = await screen.findByTestId("link-edition-dialog");
    expect(dialog).toHaveTextContent(/records that the two books are editions of one work/i);
    expect(dialog).toHaveTextContent(/keeps its own position and provider link/i);
    expect(within(dialog).getByTestId("link-edition-annotation-note")).toHaveTextContent(
      /annotations stay with the other edition; they do not move automatically/i,
    );

    await screen.findByRole("option", { name: /The Navigation Edition/ });
    await userEvent.click(screen.getByRole("option", { name: /The Navigation Edition/ }));
    await userEvent.click(screen.getByTestId("link-edition-confirm"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("link_book_edition", {
        sourceBookId: 41,
        targetBookId: 1,
      });
    });
  });

  it("lists linked editions with the surface each one belongs to", async () => {
    mockInvoke({
      get_library_stats: { bookCount: 1, collectionCount: 0 },
      list_books: [makeBook()],
      list_book_editions: [
        {
          id: 41,
          bookUid: "abcdefabcdefabcdefabcdefabcdefab",
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: false,
          progressPercent: null,
          providers: [],
        },
      ],
    });

    render(
      <AppStateProvider
        initialState={{
          view: "detail",
          section: { kind: "smart", id: "all-books" },
          selectedBookId: 1,
          libraryQuery: "",
        }}
      >
        <LibraryDataProvider>
          <BookDetail />
        </LibraryDataProvider>
      </AppStateProvider>,
    );

    const editions = await screen.findByTestId("detail-editions");
    expect(editions).toHaveTextContent("The Navigation Edition");
    expect(editions).toHaveTextContent("Grace Hopper");
    expect(editions).toHaveTextContent("Detached");
    expect(editions).toHaveTextContent("Not started");
    expect(
      within(editions).queryByRole("button", { name: /^The Navigation Edition/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("detail-editions-empty")).not.toBeInTheDocument();
  });

  it("offers an unlink affordance on every linked-edition row", async () => {
    renderDetail([makeBook(), makeBook({ id: 41 })], [makeBookFile()], {
      list_book_editions: [
        {
          id: 41,
          bookUid: "abcdefabcdefabcdefabcdefabcdefab",
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: false,
          progressPercent: null,
          providers: [],
        },
        {
          id: 42,
          bookUid: "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
          title: "The Library Edition",
          author: "Grace Hopper",
          inLibrary: true,
          progressPercent: 12,
          providers: [],
        },
      ],
    });

    const editions = await screen.findByTestId("detail-editions");
    expect(within(editions).getByTestId("detail-edition-unlink-41")).toHaveAccessibleName(
      "Unlink The Navigation Edition",
    );
    expect(within(editions).getByTestId("detail-edition-unlink-42")).toHaveAccessibleName(
      "Unlink The Library Edition",
    );
  });

  it("unlinks a linked edition after confirming", async () => {
    mockInvoke({
      get_library_stats: { bookCount: 1, collectionCount: 0 },
      list_books: [makeBook()],
      list_book_editions: [
        {
          id: 41,
          bookUid: "abcdefabcdefabcdefabcdefabcdefab",
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: false,
          progressPercent: null,
          providers: [],
        },
      ],
      unlink_book_edition: true,
    });

    render(
      <AppStateProvider
        initialState={{
          view: "detail",
          section: { kind: "smart", id: "all-books" },
          selectedBookId: 1,
          libraryQuery: "",
        }}
      >
        <LibraryDataProvider>
          <BookDetail />
        </LibraryDataProvider>
      </AppStateProvider>,
    );

    await screen.findByTestId("detail-title");
    await userEvent.click(await screen.findByTestId("detail-edition-unlink-41"));

    const dialog = await screen.findByTestId("unlink-edition-dialog");
    expect(dialog).toHaveTextContent(/removes the confirmed relation/i);
    expect(dialog).toHaveTextContent(/keep their identities, files, reading positions/i);

    await userEvent.click(screen.getByTestId("unlink-edition-confirm"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("unlink_book_edition", {
        sourceBookId: 41,
        targetBookId: 1,
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("unlink-edition-dialog")).not.toBeInTheDocument();
    });
  });

  it("offers the move affordance on the edition that holds a provider link", async () => {
    renderDetail([makeBook()], [makeBookFile()], {
      list_book_editions: [
        {
          id: 41,
          bookUid: "abcdefabcdefabcdefabcdefabcdefab",
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: false,
          progressPercent: null,
          providers: ["hardcover"],
        },
        {
          id: 42,
          bookUid: "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
          title: "The Library Edition",
          author: "Grace Hopper",
          inLibrary: true,
          progressPercent: 12,
          providers: [],
        },
      ],
    });

    const editions = await screen.findByTestId("detail-editions");
    expect(within(editions).getByTestId("detail-edition-move-41")).toHaveAccessibleName(
      "Move Hardcover link from The Navigation Edition to this edition",
    );
    expect(within(editions).queryByTestId("detail-edition-move-42")).not.toBeInTheDocument();
  });

  it("hides the move affordance when this edition already tracks the provider", async () => {
    renderDetail(
      [
        makeBook({
          providerLinks: [makeProviderLink({ bookUid: "0123456789abcdef0123456789abcdef" })],
        }),
      ],
      [makeBookFile()],
      {
        list_book_editions: [
          {
            id: 41,
            bookUid: "abcdefabcdefabcdefabcdefabcdefab",
            title: "The Navigation Edition",
            author: "Grace Hopper",
            inLibrary: false,
            progressPercent: null,
            providers: ["hardcover"],
          },
        ],
      },
    );

    const editions = await screen.findByTestId("detail-editions");
    expect(within(editions).queryByTestId("detail-edition-move-41")).not.toBeInTheDocument();
    expect(within(editions).getByTestId("detail-edition-unlink-41")).toBeInTheDocument();
  });

  it("offers the move affordance only when every provider link can move", async () => {
    renderDetail(
      [
        makeBook({
          providerLinks: [makeProviderLink({ bookUid: "0123456789abcdef0123456789abcdef" })],
        }),
      ],
      [makeBookFile()],
      {
        list_book_editions: [
          {
            id: 41,
            bookUid: "abcdefabcdefabcdefabcdefabcdefab",
            title: "The Navigation Edition",
            author: "Grace Hopper",
            inLibrary: false,
            progressPercent: null,
            // hardcover overlaps with what this edition tracks; the move RPC
            // takes every link or rejects, so a partial overlap hides it.
            providers: ["hardcover", "storygraph"],
          },
          {
            id: 42,
            bookUid: "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
            title: "The Library Edition",
            author: "Grace Hopper",
            inLibrary: true,
            progressPercent: 12,
            providers: ["storygraph", "worldcat"],
          },
        ],
      },
    );

    const editions = await screen.findByTestId("detail-editions");
    expect(within(editions).queryByTestId("detail-edition-move-41")).not.toBeInTheDocument();
    expect(within(editions).getByTestId("detail-edition-move-42")).toHaveAccessibleName(
      "Move storygraph, worldcat link from The Library Edition to this edition",
    );
  });

  it("moves a provider link to this edition after confirming", async () => {
    mockInvoke({
      get_library_stats: { bookCount: 1, collectionCount: 0 },
      list_books: [makeBook()],
      list_book_editions: [
        {
          id: 41,
          bookUid: "abcdefabcdefabcdefabcdefabcdefab",
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: false,
          progressPercent: null,
          providers: ["hardcover"],
        },
      ],
      move_provider_links: {
        sourceBookUid: "abcdefabcdefabcdefabcdefabcdefab",
        targetBookUid: "0123456789abcdef0123456789abcdef",
        movedProviders: ["hardcover"],
      },
    });

    render(
      <AppStateProvider
        initialState={{
          view: "detail",
          section: { kind: "smart", id: "all-books" },
          selectedBookId: 1,
          libraryQuery: "",
        }}
      >
        <LibraryDataProvider>
          <BookDetail />
        </LibraryDataProvider>
      </AppStateProvider>,
    );

    await screen.findByTestId("detail-title");
    await userEvent.click(await screen.findByTestId("detail-edition-move-41"));

    const dialog = await screen.findByTestId("move-provider-link-dialog");
    expect(dialog).toHaveTextContent(
      /moves hardcover's link, its reading status, and its queued page turn/i,
    );
    expect(dialog).toHaveTextContent(/keeps its own reading position and annotations/i);

    await userEvent.click(screen.getByTestId("move-provider-link-confirm"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("move_provider_links", {
        sourceBookId: 41,
        targetBookId: 1,
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("move-provider-link-dialog")).not.toBeInTheDocument();
    });
  });

  it("opens a linked edition's overview and shows its reading position", async () => {
    const editionBook = makeBook({
      id: 41,
      bookUid: "abcdefabcdefabcdefabcdefabcdefab",
      path: "/tmp/library/navigation.epub",
      title: "The Navigation Edition",
      author: "Grace Hopper",
      progressPercent: 90,
    });
    renderDetail([makeBook(), editionBook], [makeBookFile()], {
      list_book_editions: [
        {
          id: 41,
          bookUid: editionBook.bookUid,
          title: "The Navigation Edition",
          author: "Grace Hopper",
          inLibrary: true,
          progressPercent: 90,
          providers: [],
        },
      ],
    });

    const editions = await screen.findByTestId("detail-editions");
    expect(editions).toHaveTextContent("90% read");
    await userEvent.click(
      within(editions).getByRole("button", { name: /^The Navigation Edition/ }),
    );

    expect(await screen.findByTestId("detail-title")).toHaveTextContent("The Navigation Edition");
    expect(screen.getByTestId("detail-tab-overview")).toHaveAttribute("data-state", "active");
  });
});
