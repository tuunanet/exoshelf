import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { HardcoverRating } from "@/components/books/hardcover/HardcoverRating";
import { HardcoverSection } from "@/components/books/hardcover/HardcoverSection";
import type {
  HardcoverEditionFacts,
  HardcoverMatchState,
} from "../../electron/shared/hardcoverMatch";
import { makeBook } from "./factories";
import { hardcoverSetRatingMock, mockInvoke } from "./mocks/bridge";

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

function makeState(rating: number | null, status: string | null = "Reading"): HardcoverMatchState {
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
    userBook: { rating, status },
  };
}

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function renderSection(state: HardcoverMatchState) {
  return render(
    <HardcoverSection book={makeBook()} state={state} onChangeMatch={vi.fn()} onFinish={vi.fn()} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({});
  setOnline(true);
});

afterEach(() => {
  setOnline(true);
});

describe("HardcoverRating", () => {
  it("draws five star slots, each split into two half-star radios", () => {
    renderSection(makeState(4.5));

    expect(screen.getAllByTestId("hardcover-rating-star")).toHaveLength(5);
    expect(screen.getAllByRole("radio")).toHaveLength(10);
    expect(
      screen.getAllByTestId("hardcover-rating-star-fill").map((fill) => fill.style.width),
    ).toEqual(["100%", "100%", "100%", "100%", "50%"]);
  });

  it("previews half stars on hover and boxes the selected star", async () => {
    const user = userEvent.setup();
    renderSection(makeState(2));

    const stars = screen.getAllByTestId("hardcover-rating-star");
    expect(stars.filter((star) => star.getAttribute("data-selected") === "true")).toHaveLength(1);
    expect(stars[1]).toHaveAttribute("data-selected", "true");

    await user.hover(screen.getByTestId("hardcover-rating-4.5"));

    expect(screen.getByTestId("hardcover-rating-value")).toHaveTextContent("4.5 out of 5");
    expect(
      screen.getAllByTestId("hardcover-rating-star-fill").map((fill) => fill.style.width),
    ).toEqual(["100%", "100%", "100%", "100%", "50%"]);
    expect(stars[1]).toHaveAttribute("data-selected", "true");

    await user.unhover(screen.getByTestId("hardcover-rating-4.5"));

    expect(screen.getByTestId("hardcover-rating-value")).toHaveTextContent("2 out of 5");
    expect(
      screen.getAllByTestId("hardcover-rating-star-fill").map((fill) => fill.style.width),
    ).toEqual(["100%", "100%", "0%", "0%", "0%"]);
  });

  it("makes the nearest half the tab stop for a non-half cached rating", () => {
    renderSection(makeState(3.7));

    const tabbable = screen.getAllByRole("radio").filter((radio) => radio.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toHaveAttribute("data-testid", "hardcover-rating-3.5");
  });

  it("renders the cached value as text and marks the exact radio", () => {
    renderSection(makeState(4.5));

    expect(screen.getByTestId("hardcover-section-reader-rating")).toHaveTextContent("4.5 out of 5");
    expect(screen.getByTestId("hardcover-rating-4.5")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("hardcover-rating-4")).toHaveAttribute("aria-checked", "false");
  });

  it("sends the exact half-star request when a rating is picked", async () => {
    const user = userEvent.setup();
    renderSection(makeState(2));

    await user.click(screen.getByTestId("hardcover-rating-4.5"));

    await waitFor(() =>
      expect(hardcoverSetRatingMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, rating: 4.5 }),
    );
  });

  it("keeps the picked rating visible while the write is in flight", async () => {
    const user = userEvent.setup();
    let finish!: (value: { rating: number | null; status: string | null }) => void;
    hardcoverSetRatingMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderSection(makeState(2));

    await user.click(screen.getByTestId("hardcover-rating-4.5"));

    expect(screen.getByTestId("hardcover-rating-value")).toHaveTextContent("4.5 out of 5");
    expect(screen.getByTestId("hardcover-rating-4.5")).toHaveAttribute("aria-checked", "true");

    finish({ rating: 4.5, status: "Reading" });
    await waitFor(() => expect(hardcoverSetRatingMock).toHaveBeenCalled());
  });

  it("clears with a null rating", async () => {
    const user = userEvent.setup();
    renderSection(makeState(4));

    await user.click(screen.getByTestId("hardcover-rating-clear"));

    await waitFor(() =>
      expect(hardcoverSetRatingMock).toHaveBeenCalledWith({ bookUid: BOOK_UID, rating: null }),
    );
  });

  it("disables the control and says so while offline", async () => {
    setOnline(false);
    renderSection(makeState(4));

    expect(screen.getByTestId("hardcover-rating-offline")).toHaveTextContent(/internet/i);
    expect(screen.getByTestId("hardcover-rating-4")).toBeDisabled();
    expect(screen.getByTestId("hardcover-rating-5")).toBeDisabled();
    expect(screen.getByTestId("hardcover-rating-clear")).toBeDisabled();
  });

  it("shows a failed write and keeps the cached rating", async () => {
    const user = userEvent.setup();
    hardcoverSetRatingMock.mockRejectedValueOnce(new Error("Hardcover is unreachable."));
    renderSection(makeState(2));

    await user.click(screen.getByTestId("hardcover-rating-4.5"));

    expect(await screen.findByTestId("hardcover-section-error")).toHaveTextContent(
      "Hardcover is unreachable.",
    );
    expect(screen.getByTestId("hardcover-section-reader-rating")).toHaveTextContent("2 out of 5");
  });

  it("does not write past either end of the scale", async () => {
    const user = userEvent.setup();
    const changes: Array<number | null> = [];
    const { rerender } = render(
      <HardcoverRating value={5} disabled={false} onRatingChange={(next) => changes.push(next)} />,
    );

    screen.getByTestId("hardcover-rating-5").focus();
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{ArrowUp}");
    expect(changes).toEqual([]);

    rerender(
      <HardcoverRating
        value={0.5}
        disabled={false}
        onRatingChange={(next) => changes.push(next)}
      />,
    );
    screen.getByTestId("hardcover-rating-0.5").focus();
    await user.keyboard("{ArrowLeft}");
    await user.keyboard("{ArrowDown}");
    expect(changes).toEqual([]);
  });

  it("moves by half a star with the arrow keys", async () => {
    const user = userEvent.setup();
    const changes: Array<number | null> = [];

    function Controlled() {
      const [value, setValue] = useState<number | null>(4);
      return (
        <HardcoverRating
          value={value}
          disabled={false}
          onRatingChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
        />
      );
    }

    render(<Controlled />);
    screen.getByTestId("hardcover-rating-4").focus();
    await user.keyboard("{ArrowRight}");

    expect(changes).toEqual([4.5]);
    expect(screen.getByTestId("hardcover-rating-4.5")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("hardcover-rating-value")).toHaveTextContent("4.5 out of 5");
  });
});
