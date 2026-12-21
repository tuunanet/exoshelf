import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render, waitFor } from "@testing-library/react";

import { useHardcoverReaderSession } from "@/components/reader/shell/useHardcoverReaderSession";
import type { HardcoverStatus } from "@/lib/bridge";
import { HardcoverContext } from "@/state/hardcoverState";
import type { HardcoverMatchState } from "../../electron/shared/hardcoverMatch";
import { makeBook } from "./factories";
import { hardcoverReadUserBookMock, mockInvoke } from "./mocks/bridge";

import { makeHardcoverStatus } from "./factories";
const BOOK_UID = "0123456789abcdef0123456789abcdef";
const SIGNED_IN: HardcoverStatus = makeHardcoverStatus({
  enabled: true,
  signedIn: true,
  username: "Reader",
  error: null,
});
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
      genres: [],
      rating: null,
      ratingsCount: null,
      edition: null,
      editions: [],
    },
  },
  missCheckedAt: null,
  userBook: null,
};

function Session({ book }: { book: ReturnType<typeof makeBook> | null }) {
  useHardcoverReaderSession(book);
  return null;
}

function renderSession(book = makeBook({ bookUid: BOOK_UID }), status = SIGNED_IN) {
  return render(
    <HardcoverContext.Provider value={{ status, setStatus: vi.fn(), refresh: vi.fn() }}>
      <Session book={book} />
    </HardcoverContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInvoke({ get_provider_match_state: MATCHED });
});

describe("useHardcoverReaderSession", () => {
  it("reads the reader's Hardcover entry once when the reader opens", async () => {
    renderSession();

    await waitFor(() =>
      expect(hardcoverReadUserBookMock).toHaveBeenCalledWith({
        bookUid: BOOK_UID,
        hardcoverBookId: 501,
      }),
    );
    expect(hardcoverReadUserBookMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing while Hardcover is off or signed out", () => {
    renderSession(makeBook({ bookUid: BOOK_UID }), { ...SIGNED_IN, signedIn: false });

    expect(hardcoverReadUserBookMock).not.toHaveBeenCalled();
  });

  it("does not replace an existing match read for the same open book", async () => {
    const { rerender } = renderSession();
    await waitFor(() => expect(hardcoverReadUserBookMock).toHaveBeenCalledTimes(1));

    rerender(
      <HardcoverContext.Provider
        value={{ status: SIGNED_IN, setStatus: vi.fn(), refresh: vi.fn() }}
      >
        <Session book={makeBook({ bookUid: BOOK_UID })} />
      </HardcoverContext.Provider>,
    );
    expect(hardcoverReadUserBookMock).toHaveBeenCalledTimes(1);
  });
});
