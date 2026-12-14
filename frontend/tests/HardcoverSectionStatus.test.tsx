import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverSection } from "@/components/books/hardcover/HardcoverSection";
import type {
  HardcoverEditionFacts,
  HardcoverMatchState,
} from "../../electron/shared/hardcoverMatch";
import { makeBook } from "./factories";
import { hardcoverSetStatusMock, mockInvoke } from "./mocks/bridge";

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
  return {
    match: {
      editionId: edition.id,
      coverPath: null,
      facts: {
        hardcoverBookId: 4471,
        slug: "dune",
        title: "Dune",
        authors: ["Frank Herbert"],
        year: 1965,
        series: null,
        genres: [],
        rating: 4.5,
        ratingsCount: 10,
        edition,
        editions: [edition],
      },
    },
    missCheckedAt: null,
    userBook: { rating: 4.5, status: "reading" },
    ...overrides,
  };
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function renderSection(
  state: HardcoverMatchState = makeState(),
  onFinish = vi.fn(),
  book = makeBook(),
) {
  return render(
    <HardcoverSection book={book} state={state} onChangeMatch={vi.fn()} onFinish={onFinish} />,
  );
}

function statusSelect() {
  return screen.getByTestId("hardcover-section-status-select");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
  setOnline(true);
});

afterEach(() => {
  setOnline(true);
});

describe("HardcoverSection status picker", () => {
  it("renders the cached status with exactly the five Hardcover values", () => {
    renderSection(makeState({ userBook: { rating: 4.5, status: "reading" } }));

    expect(statusSelect()).toHaveValue("reading");
    const options = within(statusSelect()).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Want to Read",
      "Currently Reading",
      "Read",
      "Paused",
      "Did Not Finish",
    ]);
  });

  it("offers the picker before the book is shelved, with no value selected", () => {
    renderSection(makeState({ userBook: null }));

    expect(statusSelect()).toHaveValue("");
    expect(within(statusSelect()).getByText("Not in your Hardcover library yet")).toBeDisabled();
  });

  it("shows the book was removed instead of a stale cached status", () => {
    renderSection(
      makeState({
        userBook: { rating: 4.5, status: "reading", removedOnSite: true },
      }),
    );

    expect(statusSelect()).toHaveValue("");
    expect(within(statusSelect()).getByText("Removed from your Hardcover library")).toBeDisabled();
    expect(screen.getByTestId("hardcover-section-status-note")).toHaveTextContent(
      "Removed from your Hardcover library. It is no longer on the shelf. Pick a status to add it back.",
    );
  });

  it("calls the bridge exactly once with the chosen value", async () => {
    const user = userEvent.setup();
    renderSection();

    await user.selectOptions(statusSelect(), "paused");

    expect(hardcoverSetStatusMock).toHaveBeenCalledTimes(1);
    expect(hardcoverSetStatusMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, status: "paused" });
  });

  it("picking Read also runs the local finish path", async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    renderSection(makeState({ userBook: { rating: 4.5, status: "reading" } }), onFinish);

    await user.selectOptions(statusSelect(), "read");

    expect(onFinish).toHaveBeenCalledOnce();
    expect(hardcoverSetStatusMock).toHaveBeenCalledTimes(1);
    expect(hardcoverSetStatusMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, status: "read" });
  });

  it("the Read pick waits for the local finish before writing remotely", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const onFinish = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    renderSection(makeState({ userBook: { rating: 4.5, status: "reading" } }), onFinish);

    await user.selectOptions(statusSelect(), "read");

    expect(onFinish).toHaveBeenCalledOnce();
    expect(hardcoverSetStatusMock).not.toHaveBeenCalled();

    release();
    await waitFor(() =>
      expect(hardcoverSetStatusMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, status: "read" }),
    );
  });

  it("keeps the picked status visible while the write is in flight", async () => {
    const user = userEvent.setup();
    let finish!: (value: { rating: number | null; status: string | null }) => void;
    hardcoverSetStatusMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderSection();

    await user.selectOptions(statusSelect(), "paused");

    expect(statusSelect()).toHaveValue("paused");

    finish({ rating: 4.5, status: "Paused" });
    await waitFor(() => expect(hardcoverSetStatusMock).toHaveBeenCalled());
  });

  it("the remote-only values leave the local finish path alone", async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    renderSection(makeState({ userBook: { rating: 4.5, status: "reading" } }), onFinish);

    await user.selectOptions(statusSelect(), "want_to_read");

    expect(onFinish).not.toHaveBeenCalled();
    expect(hardcoverSetStatusMock).toHaveBeenCalledWith({
      bookUid: BOOK_UID,
      status: "want_to_read",
    });
  });

  it("shows a failed write inline and reverts the label", async () => {
    const user = userEvent.setup();
    hardcoverSetStatusMock.mockRejectedValueOnce(new Error("Hardcover is unreachable."));
    renderSection();

    await user.selectOptions(statusSelect(), "paused");

    expect(await screen.findByTestId("hardcover-section-error")).toHaveTextContent(
      "Hardcover is unreachable.",
    );
    expect(statusSelect()).toHaveValue("reading");
  });

  it("keeps working when the book's files are missing", async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    renderSection(makeState(), onFinish, makeBook({ available: false }));

    await user.selectOptions(statusSelect(), "read");

    expect(onFinish).toHaveBeenCalledOnce();
    expect(hardcoverSetStatusMock).toHaveBeenCalledTimes(1);
    expect(hardcoverSetStatusMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, status: "read" });
  });

  it("disables the picker while offline", () => {
    setOnline(false);
    renderSection();

    expect(statusSelect()).toBeDisabled();
  });
});
