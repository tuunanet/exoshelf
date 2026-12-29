import { describe, expect, it, vi } from "vite-plus/test";

import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";
import { IPC_CHANNELS, SIDECAR_METHODS } from "../../../electron/shared/pathSchema";

/**
 * Path-B channels for "Update from Hardcover": main validates the uid, ids,
 * form shape, and cover flag before the adapter sees them. Cover bytes and
 * catalog reads never cross the renderer boundary.
 */

const ALLOWED = "app://bundle/index.html";
const BOOK_UID = "a".repeat(32);

function senderEvent(): { senderFrame: { url: string } } {
  return { senderFrame: { url: ALLOWED } };
}

function harness(): {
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
    matchBook: vi.fn(),
    searchBooks: vi.fn(),
    acceptMatch: vi.fn(),
    pasteLink: vi.fn(),
    readUserBook: vi.fn(),
    setRating: vi.fn(),
    setStatus: vi.fn(),
    readComparison: vi.fn(async () => ({}) as never),
    applyMetadata: vi.fn(async () => ({}) as never),
    rebuildPreview: vi.fn(async () => ({}) as never),
    rebuildCancel: vi.fn(async () => "cancelled" as const),
    rebuildApply: vi.fn(),
    recoveryConsent: vi.fn(),
    recoveryGrant: vi.fn(),
    recoveryRevoke: vi.fn(),
    recoveryRun: vi.fn(async () => null),
    recoveryApprove: vi.fn(async () => null),
    recoveryRetry: vi.fn(async () => null),
    recoveryConfirmSource: vi.fn(async () => null),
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

function validForm(): Record<string, unknown> {
  return {
    title: "Dune",
    subtitle: null,
    publisher: "Ace",
    language: "en",
    isbn: "9780441013593",
    description: null,
    publicationDate: "1965",
    series: "Dune",
    seriesIndex: 1,
    authors: ["Frank Herbert"],
    subjects: ["Science Fiction"],
  };
}

describe("update-from-Hardcover Path-B validation", () => {
  it("refuses malformed comparison params before the adapter sees them", async () => {
    const { handlers, hardcover } = harness();
    const read = handlers.get(IPC_CHANNELS.hardcoverReadComparison)!;
    await expect(read(senderEvent(), { bookUid: "nope", hardcoverBookId: 42 })).rejects.toThrow(
      /bookUid/,
    );
    await expect(read(senderEvent(), { bookUid: BOOK_UID, hardcoverBookId: 0 })).rejects.toThrow(
      /hardcoverBookId/,
    );
    await expect(read(senderEvent(), { bookUid: BOOK_UID, hardcoverBookId: "42" })).rejects.toThrow(
      /hardcoverBookId/,
    );
    expect(hardcover.readComparison).not.toHaveBeenCalled();
  });

  it("refuses malformed apply params before the adapter sees them", async () => {
    const { handlers, hardcover } = harness();
    const apply = handlers.get(IPC_CHANNELS.hardcoverApplyMetadata)!;
    const base = { bookId: 1, bookUid: BOOK_UID, form: validForm(), applyCover: false };

    await expect(apply(senderEvent(), { ...base, bookId: 0 })).rejects.toThrow(/bookId/);
    await expect(apply(senderEvent(), { ...base, bookUid: "nope" })).rejects.toThrow(/bookUid/);
    await expect(apply(senderEvent(), { ...base, applyCover: "yes" })).rejects.toThrow(
      /applyCover/,
    );
    await expect(apply(senderEvent(), { ...base, form: { title: "" } })).rejects.toThrow(/title/);
    await expect(
      apply(senderEvent(), { ...base, form: { title: "T", seriesIndex: Number.NaN } }),
    ).rejects.toThrow(/seriesIndex/);
    await expect(
      apply(senderEvent(), { ...base, form: { title: "T", authors: "Frank" } }),
    ).rejects.toThrow(/authors/);
    await expect(
      apply(senderEvent(), { ...base, form: { title: "T", subjects: [1] } }),
    ).rejects.toThrow(/subjects/);
    await expect(apply(senderEvent(), { ...base, form: null })).rejects.toThrow(/form/);
    expect(hardcover.applyMetadata).not.toHaveBeenCalled();
  });

  it("passes well-formed params through with a normalized form", async () => {
    const { handlers, hardcover } = harness();
    const apply = handlers.get(IPC_CHANNELS.hardcoverApplyMetadata)!;

    await apply(senderEvent(), {
      bookId: 7,
      bookUid: BOOK_UID,
      form: { title: "Dune", authors: ["Frank Herbert"], subjects: [], seriesIndex: 2 },
      applyCover: true,
    });

    expect(hardcover.applyMetadata).toHaveBeenCalledWith({
      bookId: 7,
      bookUid: BOOK_UID,
      applyCover: true,
      form: {
        title: "Dune",
        subtitle: null,
        publisher: null,
        language: null,
        isbn: null,
        description: null,
        publicationDate: null,
        series: null,
        seriesIndex: 2,
        authors: ["Frank Herbert"],
        subjects: [],
      },
    });
  });

  it("keeps the adapter-internal write methods off the renderer allowlist", () => {
    for (const method of ["apply_book_metadata", "set_book_cover_bytes"]) {
      expect(SIDECAR_METHODS.has(method)).toBe(false);
      expect(() => validateInvokeParams(method, { bookId: 1 }, new IssuedPaths())).toThrow(
        /method not allowed/,
      );
    }
  });
});
