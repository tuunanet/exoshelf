import { describe, expect, it, vi } from "vite-plus/test";

import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";
import { IPC_CHANNELS } from "../../../electron/shared/pathSchema";

/**
 * The Hardcover matching surface added by slice 2: the three Path-A sidecar
 * methods the renderer may invoke, and the five Path-B channels whose params
 * main checks itself (they skip `validateInvokeParams`).
 */

const ALLOWED = "app://bundle/index.html";
const BOOK_UID = "a".repeat(32);

function senderEvent(): { senderFrame: { url: string } } {
  return { senderFrame: { url: ALLOWED } };
}

function issued(): IssuedPaths {
  return new IssuedPaths();
}

function matchingHandlers(): {
  handlers: Map<string, IpcHandler>;
  hardcover: Record<string, ReturnType<typeof vi.fn>>;
} {
  const handlers = new Map<string, IpcHandler>();
  const hardcover = {
    status: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    confirmAccount: vi.fn(),
    declineAccount: vi.fn(),
    matchBook: vi.fn(async () => ({ outcome: "not-found" as const })),
    searchBooks: vi.fn(async () => ({ candidates: [] })),
    acceptMatch: vi.fn(async () => ({})),
    pasteLink: vi.fn(async () => ({})),
    readUserBook: vi.fn(async () => null),
    setRating: vi.fn(async () => ({ rating: null, status: null })),
    setStatus: vi.fn(async () => ({ rating: null, status: null })),
    readComparison: vi.fn(async () => ({}) as never),
    applyMetadata: vi.fn(async () => ({}) as never),
    rebuildPreview: vi.fn(async () => ({}) as never),
    rebuildCancel: vi.fn(async () => "cancelled" as const),
    rebuildApply: vi.fn(),
    recoveryConsent: vi.fn(),
    recoveryGrant: vi.fn(),
    recoveryRevoke: vi.fn(),
    recoveryRun: vi.fn(),
    recoveryApprove: vi.fn(),
    recoveryRetry: vi.fn(),
    recoveryConfirmSource: vi.fn(),
  };
  registerIpcHandlers((channel, handler) => handlers.set(channel, handler), {
    sidecar: { call: vi.fn(async () => ({})) },
    issued: new IssuedPaths(),
    dialog: { showOpenDialog: vi.fn() },
    shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
    clipboard: { writeText: vi.fn() },
    hardcover,
    storageDirs: { dataDir: "/data", configDir: "/config" },
    debugIpc: false,
  });
  return { handlers, hardcover };
}

describe("Path-A match methods (allowlist + params)", () => {
  it("accepts well-formed params for the three renderer-visible methods", () => {
    expect(() =>
      validateInvokeParams(
        "get_provider_match_state",
        { bookUid: BOOK_UID, provider: "hardcover" },
        issued(),
      ),
    ).not.toThrow();
    expect(() =>
      validateInvokeParams(
        "set_provider_match_edition",
        { bookUid: BOOK_UID, provider: "hardcover", editionId: 12 },
        issued(),
      ),
    ).not.toThrow();
    expect(() =>
      validateInvokeParams("count_book_pages", { bookUid: BOOK_UID }, issued()),
    ).not.toThrow();
  });

  it("rejects a bad uid, provider, or edition id on the same methods", () => {
    expect(() =>
      validateInvokeParams(
        "get_provider_match_state",
        { bookUid: "nope", provider: "hardcover" },
        issued(),
      ),
    ).toThrow(/invalid bookUid/);
    expect(() =>
      validateInvokeParams("get_provider_match_state", { bookUid: BOOK_UID }, issued()),
    ).toThrow(/invalid provider/);
    expect(() =>
      validateInvokeParams(
        "set_provider_match_edition",
        { bookUid: BOOK_UID, provider: "hardcover", editionId: 0 },
        issued(),
      ),
    ).toThrow(/invalid editionId/);
    expect(() =>
      validateInvokeParams(
        "set_provider_match_edition",
        { bookUid: BOOK_UID, provider: "hardcover", editionId: "12" },
        issued(),
      ),
    ).toThrow(/invalid editionId/);
    expect(() => validateInvokeParams("count_book_pages", { bookUid: "nope" }, issued())).toThrow(
      /invalid bookUid/,
    );
  });

  it("keeps the adapter-only writes off the renderer allowlist", () => {
    for (const method of [
      "set_provider_match",
      "set_provider_match_user_book",
      "record_provider_match_miss",
      "cache_provider_cover",
    ]) {
      expect(() => validateInvokeParams(method, { bookUid: BOOK_UID }, issued())).toThrow(
        /method not allowed/,
      );
    }
  });
});

describe("Path-B matching channels (params checked in main, T-5)", () => {
  it("refuses malformed params before the adapter sees them", async () => {
    const { handlers, hardcover } = matchingHandlers();
    const match = handlers.get(IPC_CHANNELS.hardcoverMatchBook)!;
    await expect(
      match(senderEvent(), { bookUid: "not-a-uid", isbn: null, title: "A Title", author: null }),
    ).rejects.toThrow(/bookUid/);
    await expect(
      match(senderEvent(), { bookUid: BOOK_UID, isbn: 42, title: "T", author: null }),
    ).rejects.toThrow(/isbn/);
    await expect(
      match(senderEvent(), { bookUid: BOOK_UID, isbn: null, title: "", author: null }),
    ).rejects.toThrow(/title/);
    expect(hardcover.matchBook).not.toHaveBeenCalled();

    const paste = handlers.get(IPC_CHANNELS.hardcoverPasteLink)!;
    await expect(paste(senderEvent(), { bookUid: BOOK_UID, url: 7 })).rejects.toThrow(/url/);
    await expect(
      paste(senderEvent(), { bookUid: BOOK_UID, url: "x".repeat(3000) }),
    ).rejects.toThrow(/url/);
    expect(hardcover.pasteLink).not.toHaveBeenCalled();

    const accept = handlers.get(IPC_CHANNELS.hardcoverAcceptMatch)!;
    await expect(accept(senderEvent(), { bookUid: BOOK_UID, hardcoverBookId: -1 })).rejects.toThrow(
      /hardcoverBookId/,
    );
    expect(hardcover.acceptMatch).not.toHaveBeenCalled();

    const read = handlers.get(IPC_CHANNELS.hardcoverReadUserBook)!;
    await expect(read(senderEvent(), { bookUid: "x", hardcoverBookId: 42 })).rejects.toThrow(
      /bookUid/,
    );
    expect(hardcover.readUserBook).not.toHaveBeenCalled();

    const setRating = handlers.get(IPC_CHANNELS.hardcoverSetRating)!;
    await expect(setRating(senderEvent(), { bookUid: "x", rating: 4 })).rejects.toThrow(/bookUid/);
    for (const rating of ["4.5", Number.NaN, 5.5, 0.3, -0.5]) {
      await expect(setRating(senderEvent(), { bookUid: BOOK_UID, rating })).rejects.toThrow(
        /rating/,
      );
    }
    expect(hardcover.setRating).not.toHaveBeenCalled();
  });

  it("passes well-formed params straight through to the adapter", async () => {
    const { handlers, hardcover } = matchingHandlers();

    await handlers.get(IPC_CHANNELS.hardcoverMatchBook)!(senderEvent(), {
      bookUid: BOOK_UID,
      isbn: "9780547928227",
      title: "A Title",
      author: null,
    });
    expect(hardcover.matchBook).toHaveBeenCalledWith({
      bookUid: BOOK_UID,
      isbn: "9780547928227",
      title: "A Title",
      author: null,
    });

    await handlers.get(IPC_CHANNELS.hardcoverSearchBooks)!(senderEvent(), {
      title: "A Title",
      author: "",
    });
    expect(hardcover.searchBooks).toHaveBeenCalledWith({ title: "A Title", author: "" });

    await handlers.get(IPC_CHANNELS.hardcoverSetRating)!(senderEvent(), {
      bookUid: BOOK_UID,
      rating: 4.5,
    });
    expect(hardcover.setRating).toHaveBeenCalledWith({ bookUid: BOOK_UID, rating: 4.5 });

    await handlers.get(IPC_CHANNELS.hardcoverSetRating)!(senderEvent(), {
      bookUid: BOOK_UID,
      rating: 0,
    });
    expect(hardcover.setRating).toHaveBeenCalledWith({ bookUid: BOOK_UID, rating: null });

    await handlers.get(IPC_CHANNELS.hardcoverSetRating)!(senderEvent(), { bookUid: BOOK_UID });
    expect(hardcover.setRating).toHaveBeenCalledWith({ bookUid: BOOK_UID, rating: null });

    await handlers.get(IPC_CHANNELS.hardcoverSetStatus)!(senderEvent(), {
      bookUid: BOOK_UID,
      status: "dropped",
    });
    expect(hardcover.setStatus).toHaveBeenCalledWith({ bookUid: BOOK_UID, status: "dropped" });
  });

  it("refuses a status outside the picker's five values", async () => {
    const { handlers, hardcover } = matchingHandlers();
    const setStatus = handlers.get(IPC_CHANNELS.hardcoverSetStatus)!;
    for (const status of ["did_not_finish", "Currently Reading", "reading?", 2, null, undefined]) {
      await expect(setStatus(senderEvent(), { bookUid: BOOK_UID, status })).rejects.toThrow(
        /status/,
      );
    }
    expect(hardcover.setStatus).not.toHaveBeenCalled();
  });
});
