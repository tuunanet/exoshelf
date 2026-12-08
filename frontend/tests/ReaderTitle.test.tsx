import { describe, expect, it, vi, beforeEach } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/pdf/pdfEngine", async () => {
  const { findPageMatches } = await import("@/lib/pdf/pdfSearch");
  return {
    openPdfDocumentFromBook: vi.fn(),
    prewarmPdfEngine: vi.fn(async () => {}),
    cancelPdfPrewarm: vi.fn(),
    closePdfDocument: vi.fn(async () => {}),
    getPdfOutline: vi.fn(async () => []),
    getPdfPageText: vi.fn(async () => ""),
    findPageMatches,
    pdfWorkerSrc: vi.fn(() => "/assets/pdf.worker.min.mjs"),
    isRenderingCancelled: vi.fn(() => false),
    renderPdfTextLayer: vi.fn(async () => ({ cancel: vi.fn() })),
  };
});
vi.mock("@/lib/epub/readiumEngine", async () => {
  const { makeFakeReadiumModule } = await import("./mocks/readiumEngine");
  return makeFakeReadiumModule();
});

import { AppShell } from "@/components/layout/AppShell";
import { openPdfDocumentFromBook } from "@/lib/pdf/pdfEngine";
import { ThemeStateProvider } from "@/state/ThemeStateProvider";
import { makeAnnotation, makeBook } from "./factories";
import { makeFakePdfDocument } from "./mocks/pdfEngine";
import { fakeEpubHandles, FAKE_LOCATOR } from "./mocks/readiumEngine";
import { invokeMock, mockInvoke } from "./mocks/bridge";

beforeEach(() => {
  fakeEpubHandles.length = 0;
});

/** The reader shell with the PDF fixture book open, minimized to the header. */
function renderPdfReader() {
  const book = makeBook({
    id: 1,
    format: "pdf",
    path: "/tmp/library/minimal.pdf",
    title: "A Minimal PDF",
  });
  vi.mocked(openPdfDocumentFromBook).mockResolvedValue(
    makeFakePdfDocument(3) as unknown as Awaited<ReturnType<typeof openPdfDocumentFromBook>>,
  );
  invokeMock.mockClear();
  mockInvoke({
    get_library_stats: { bookCount: 1, collectionCount: 0 },
    list_books: [book],
    get_reading_progress: null,
    save_reading_progress: null,
    mark_book_opened: null,
    list_annotations: [],
    create_annotation: makeAnnotation({
      id: 1,
      kind: "bookmark",
      cfi: FAKE_LOCATOR.section2,
      chapterHref: "chapter1.xhtml",
      pageNumber: null,
      rects: null,
      text: null,
    }),
    update_annotation: null,
    delete_annotation: true,
  });
  return render(
    <ThemeStateProvider>
      <AppShell
        initialState={{
          view: "reader",
          section: { kind: "smart", id: "all-books" },
          selectedBookId: 1,
          libraryQuery: "",
        }}
      />
    </ThemeStateProvider>,
  );
}

describe("Reader header title (tuxbooks-8ahd)", () => {
  it("reveals the full title on hover only while it is truncated", async () => {
    renderPdfReader();
    await screen.findByTestId("pdf-canvas");

    const title = screen.getByTestId("reader-title");
    const stubWidths = (clientWidth: number, scrollWidth: number) => {
      Object.defineProperty(title, "clientWidth", { configurable: true, value: clientWidth });
      Object.defineProperty(title, "scrollWidth", { configurable: true, value: scrollWidth });
    };
    // Radix marks open tooltip content "instant-open"/"delayed-open", never
    // "open", and closed content lingers in jsdom (no animationend fires).
    const openTooltip = () =>
      document.querySelector<HTMLElement>('[role="tooltip"]:not([data-state="closed"])');
    const enter = () => {
      fireEvent.pointerEnter(title, { pointerType: "mouse" });
      fireEvent.pointerMove(title, { pointerType: "mouse" });
    };

    stubWidths(300, 300);
    enter();
    // 800ms outlasts AppShell's 500ms tooltip open delay; none may have appeared.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(openTooltip()).toBeNull();
    fireEvent.pointerLeave(title, { pointerType: "mouse" });

    stubWidths(100, 300);
    enter();
    await waitFor(() => expect(openTooltip()).toHaveTextContent("A Minimal PDF"));
  });
});
