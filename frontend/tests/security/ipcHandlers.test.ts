import path from "node:path";
import os from "node:os";

import { describe, expect, it, vi } from "vite-plus/test";

import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths } from "../../../electron/main/ipcPolicy";
import type { StorageDirs } from "../../../electron/main/storageSizing";
import { IPC_CHANNELS } from "../../../electron/shared/pathSchema";
import { makeHardcoverStatus } from "../factories";

/**
 * The sender gate, T-6: every renderer-facing channel rejects a sender that
 * is not the application page before touching anything native. Per-channel
 * behavior lives in `ipcHandlersChannels.test.ts` (data management) and
 * `hardcoverMatchIpc.test.ts` (the matching surface).
 */

const ALLOWED = "app://bundle/index.html";
const HOSTILE = "app://evil/index.html";
const BOOK_UID = "a".repeat(32);
const STORAGE_DIRS: StorageDirs = {
  dataDir: path.join(os.tmpdir(), `ipc-gate-missing-data-${process.pid}`),
  configDir: path.join(os.tmpdir(), `ipc-gate-missing-config-${process.pid}`),
};

const ALL_CHANNELS = [
  IPC_CHANNELS.invoke,
  IPC_CHANNELS.dialog,
  IPC_CHANNELS.reveal,
  IPC_CHANNELS.storageReport,
  IPC_CHANNELS.openDataFolder,
  IPC_CHANNELS.openLibraryLocation,
  IPC_CHANNELS.openSyncFolder,
  IPC_CHANNELS.copyDataPath,
  IPC_CHANNELS.copyLibraryLocationPath,
  IPC_CHANNELS.copyText,
  IPC_CHANNELS.clearCache,
  IPC_CHANNELS.hardcoverSignIn,
  IPC_CHANNELS.hardcoverSignOut,
  IPC_CHANNELS.hardcoverStatus,
  IPC_CHANNELS.hardcoverMatchBook,
  IPC_CHANNELS.hardcoverSearchBooks,
  IPC_CHANNELS.hardcoverAcceptMatch,
  IPC_CHANNELS.hardcoverPasteLink,
  IPC_CHANNELS.hardcoverReadUserBook,
  IPC_CHANNELS.hardcoverSetRating,
  IPC_CHANNELS.hardcoverSetStatus,
  IPC_CHANNELS.hardcoverReadComparison,
  IPC_CHANNELS.hardcoverApplyMetadata,
  IPC_CHANNELS.hardcoverRebuildPreview,
  IPC_CHANNELS.hardcoverRebuildCancel,
  IPC_CHANNELS.hardcoverRebuildApply,
];

const MATCHING_METHODS: Record<
  string,
  | "matchBook"
  | "searchBooks"
  | "acceptMatch"
  | "pasteLink"
  | "readUserBook"
  | "setRating"
  | "setStatus"
> = {
  [IPC_CHANNELS.hardcoverMatchBook]: "matchBook",
  [IPC_CHANNELS.hardcoverSearchBooks]: "searchBooks",
  [IPC_CHANNELS.hardcoverAcceptMatch]: "acceptMatch",
  [IPC_CHANNELS.hardcoverPasteLink]: "pasteLink",
  [IPC_CHANNELS.hardcoverReadUserBook]: "readUserBook",
  [IPC_CHANNELS.hardcoverSetRating]: "setRating",
  [IPC_CHANNELS.hardcoverSetStatus]: "setStatus",
};

function senderEvent(url: string): { senderFrame: { url: string } } {
  return { senderFrame: { url } };
}

function argsFor(channel: string): unknown[] {
  if (channel === IPC_CHANNELS.invoke) return ["list_books", {}];
  if (channel === IPC_CHANNELS.dialog) return ["directory"];
  if (channel === IPC_CHANNELS.storageReport) return [];
  if (channel === IPC_CHANNELS.openDataFolder) return ["app-data"];
  if (channel === IPC_CHANNELS.openLibraryLocation) return [1];
  if (channel === IPC_CHANNELS.openSyncFolder) return [];
  if (channel === IPC_CHANNELS.copyDataPath) return ["app-data"];
  if (channel === IPC_CHANNELS.copyLibraryLocationPath) return [1];
  if (channel === IPC_CHANNELS.copyText) return ["support text"];
  if (channel === IPC_CHANNELS.clearCache) return [];
  if (channel === IPC_CHANNELS.hardcoverSignIn) return [];
  if (channel === IPC_CHANNELS.hardcoverSignOut) return [];
  if (channel === IPC_CHANNELS.hardcoverStatus) return [];
  if (channel === IPC_CHANNELS.hardcoverMatchBook) {
    return [{ bookUid: BOOK_UID, isbn: null, title: "A Title", author: null }];
  }
  if (channel === IPC_CHANNELS.hardcoverSearchBooks)
    return [{ title: "A Title", author: "An Author" }];
  if (channel === IPC_CHANNELS.hardcoverAcceptMatch) {
    return [{ bookUid: BOOK_UID, hardcoverBookId: 42 }];
  }
  if (channel === IPC_CHANNELS.hardcoverPasteLink) {
    return [{ bookUid: BOOK_UID, url: "https://hardcover.app/id/book/42" }];
  }
  if (channel === IPC_CHANNELS.hardcoverReadUserBook) {
    return [{ bookUid: BOOK_UID, hardcoverBookId: 42 }];
  }
  if (channel === IPC_CHANNELS.hardcoverSetRating) {
    return [{ bookUid: BOOK_UID, rating: 4.5 }];
  }
  if (channel === IPC_CHANNELS.hardcoverSetStatus) {
    return [{ bookUid: BOOK_UID, status: "paused" }];
  }
  if (channel === IPC_CHANNELS.hardcoverReadComparison)
    return [{ bookUid: BOOK_UID, hardcoverBookId: 42 }];
  if (channel === IPC_CHANNELS.hardcoverApplyMetadata)
    return [{ bookId: 3, bookUid: BOOK_UID, form: { title: "T" }, applyCover: false }];
  if (channel === IPC_CHANNELS.hardcoverRebuildPreview) return [{}];
  if (channel === IPC_CHANNELS.hardcoverRebuildCancel) {
    return [{ previewId: "123e4567-e89b-42d3-a456-426614174000" }];
  }
  if (channel === IPC_CHANNELS.hardcoverRebuildApply) {
    return [{ previewId: "123e4567-e89b-42d3-a456-426614174000" }];
  }
  return [3];
}

function harness(storageDirs: StorageDirs = STORAGE_DIRS) {
  const handlers = new Map<string, IpcHandler>();
  const sidecar = {
    call: vi.fn(async (method: string) => {
      if (method === "list_books") return [{ id: 3, path: "/library/3.epub" }];
      if (method === "sync_status") return { folder: "/home/me/Dropbox" };
      if (method === "get_storage_stats") return { locations: [{ id: 1, path: "/books" }] };
      return {};
    }),
  };
  const dialog = {
    showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ["/picked/one.epub"] })),
  };
  const shell = { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") };
  const clipboard = { writeText: vi.fn() };
  const hardcover = {
    status: vi.fn(async () => makeHardcoverStatus()),
    signIn: vi.fn(async () =>
      makeHardcoverStatus({ enabled: true, signedIn: true, username: "Reader" }),
    ),
    signOut: vi.fn(async () => makeHardcoverStatus({ enabled: true })),
    confirmAccount: vi.fn(async () => makeHardcoverStatus()),
    declineAccount: vi.fn(async () => makeHardcoverStatus()),
    matchBook: vi.fn(async (): Promise<{ outcome: "not-found" }> => ({ outcome: "not-found" })),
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
    rebuildApply: vi.fn(async () => ({
      completed: 0,
      skipped: 0,
      failed: 0,
      outcomes: [],
      retryAvailable: false,
      retryAfterMs: null,
      stopped: null,
    })),
    recoveryConsent: vi.fn(async () => null),
    recoveryGrant: vi.fn(async () => ({}) as never),
    recoveryRevoke: vi.fn(async () => ({}) as never),
    recoveryRun: vi.fn(async () => null),
    recoveryApprove: vi.fn(async () => null),
    recoveryRetry: vi.fn(async () => null),
    recoveryConfirmSource: vi.fn(async () => null),
  };
  registerIpcHandlers((channel, handler) => handlers.set(channel, handler), {
    sidecar,
    issued: new IssuedPaths(),
    dialog,
    shell,
    clipboard,
    hardcover,
    storageDirs,
    debugIpc: false,
  });
  return { handlers, sidecar, dialog, shell, clipboard, hardcover };
}

describe("ipcHandlers (every renderer-facing channel gates its sender, T-6)", () => {
  it.each(ALL_CHANNELS)(
    "%s rejects a disallowed sender before touching anything native",
    async (channel) => {
      const { handlers, sidecar, dialog, shell, clipboard, hardcover } = harness();
      const handler = handlers.get(channel);
      expect(handler).toBeDefined();
      await expect(handler!(senderEvent(HOSTILE) as never, ...argsFor(channel))).rejects.toThrow(
        /sender/,
      );
      expect(sidecar.call).not.toHaveBeenCalled();
      expect(dialog.showOpenDialog).not.toHaveBeenCalled();
      expect(shell.showItemInFolder).not.toHaveBeenCalled();
      expect(shell.openPath).not.toHaveBeenCalled();
      expect(clipboard.writeText).not.toHaveBeenCalled();
      expect(hardcover.status).not.toHaveBeenCalled();
      expect(hardcover.signIn).not.toHaveBeenCalled();
      expect(hardcover.signOut).not.toHaveBeenCalled();
      const matching = MATCHING_METHODS[channel];
      if (matching) expect(hardcover[matching]).not.toHaveBeenCalled();
    },
  );

  it("issues a picked sync folder to the invoke policy", async () => {
    const { handlers, sidecar, dialog } = harness();
    dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/home/me/Dropbox"],
    });

    const picked = await handlers.get(IPC_CHANNELS.dialog)!(
      senderEvent(ALLOWED) as never,
      "sync-folder",
    );
    expect(picked).toBe("/home/me/Dropbox");

    await handlers.get(IPC_CHANNELS.invoke)!(senderEvent(ALLOWED) as never, "sync_connect", {
      path: "/home/me/Dropbox",
    });
    expect(sidecar.call).toHaveBeenCalledWith("sync_connect", {
      path: "/home/me/Dropbox",
    });
  });

  it.each(ALL_CHANNELS)("%s admits the application page", async (channel) => {
    const { handlers, sidecar, dialog, shell, clipboard, hardcover } = harness();
    const handler = handlers.get(channel);
    expect(handler).toBeDefined();
    await handler!(senderEvent(ALLOWED) as never, ...argsFor(channel));
    if (channel === IPC_CHANNELS.dialog) {
      expect(dialog.showOpenDialog).toHaveBeenCalledOnce();
    }
    if (channel === IPC_CHANNELS.hardcoverStatus) {
      expect(hardcover.status).toHaveBeenCalledOnce();
    }
    if (channel === IPC_CHANNELS.hardcoverSignIn) {
      expect(hardcover.signIn).toHaveBeenCalledOnce();
    }
    if (channel === IPC_CHANNELS.hardcoverSignOut) {
      expect(hardcover.signOut).toHaveBeenCalledOnce();
    }
    const matching = MATCHING_METHODS[channel];
    if (matching) {
      expect(hardcover[matching]).toHaveBeenCalledOnce();
      expect(hardcover[matching]).toHaveBeenCalledWith(...argsFor(channel));
    }
    if (channel === IPC_CHANNELS.reveal) {
      expect(shell.showItemInFolder).toHaveBeenCalledWith("/library/3.epub");
      expect(sidecar.call).toHaveBeenCalledWith("list_books");
    }
    if (channel === IPC_CHANNELS.invoke) {
      expect(sidecar.call).toHaveBeenCalled();
    }
    if (channel === IPC_CHANNELS.openDataFolder) {
      expect(shell.openPath).toHaveBeenCalledWith(STORAGE_DIRS.dataDir);
    }
    if (channel === IPC_CHANNELS.openLibraryLocation) {
      expect(shell.openPath).toHaveBeenCalledWith("/books");
    }
    if (channel === IPC_CHANNELS.openSyncFolder) {
      expect(shell.openPath).toHaveBeenCalledWith("/home/me/Dropbox");
    }
    if (channel === IPC_CHANNELS.copyDataPath) {
      expect(clipboard.writeText).toHaveBeenCalledWith(STORAGE_DIRS.dataDir);
    }
    if (channel === IPC_CHANNELS.copyLibraryLocationPath) {
      expect(clipboard.writeText).toHaveBeenCalledWith("/books");
    }
  });
});
