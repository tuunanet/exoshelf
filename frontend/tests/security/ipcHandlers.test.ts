import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { GPU_FALLBACK_MARKER } from "../../../electron/main/gpuFallback";
import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths } from "../../../electron/main/ipcPolicy";
import type { StorageDirs } from "../../../electron/main/storageSizing";
import { IPC_CHANNELS, MAX_CLIPBOARD_TEXT_BYTES } from "../../../electron/shared/pathSchema";
import type { StorageReport } from "../../../electron/shared/storageReport";

const ALLOWED = "app://bundle/index.html";
const HOSTILE = "app://evil/index.html";
const STORAGE_DIRS: StorageDirs = {
  dataDir: path.join(os.tmpdir(), `ipc-handlers-missing-data-${process.pid}`),
  configDir: path.join(os.tmpdir(), `ipc-handlers-missing-config-${process.pid}`),
};

const LIBRARY_STATS = {
  locations: [
    {
      id: 1,
      path: "/books",
      addedAt: "2026-01-01T00:00:00.000Z",
      bookCount: 2,
      totalBytes: 3_000_000,
      missingFromDisk: false,
      status: "idle",
    },
  ],
  bookTotalBytes: 3_000_000,
  catalog: { books: 2, authors: 1, collections: 0, annotations: 0, readingProgress: 0 },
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
  IPC_CHANNELS.hardcoverReadComparison,
  IPC_CHANNELS.hardcoverApplyMetadata,
];

const BOOK_UID = "a".repeat(32);
const MATCHING_METHODS: Record<
  string,
  "matchBook" | "searchBooks" | "acceptMatch" | "pasteLink" | "readUserBook" | "setRating"
> = {
  [IPC_CHANNELS.hardcoverMatchBook]: "matchBook",
  [IPC_CHANNELS.hardcoverSearchBooks]: "searchBooks",
  [IPC_CHANNELS.hardcoverAcceptMatch]: "acceptMatch",
  [IPC_CHANNELS.hardcoverPasteLink]: "pasteLink",
  [IPC_CHANNELS.hardcoverReadUserBook]: "readUserBook",
  [IPC_CHANNELS.hardcoverSetRating]: "setRating",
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
  if (channel === IPC_CHANNELS.hardcoverReadComparison)
    return [{ bookUid: BOOK_UID, hardcoverBookId: 42 }];
  if (channel === IPC_CHANNELS.hardcoverApplyMetadata)
    return [{ bookId: 3, bookUid: BOOK_UID, form: { title: "T" }, applyCover: false }];
  return [3];
}

function harness(storageDirs: StorageDirs = STORAGE_DIRS) {
  const handlers = new Map<string, IpcHandler>();
  const sidecar = {
    call: vi.fn(async (method: string) => {
      if (method === "list_books") return [{ id: 3, path: "/library/3.epub" }];
      if (method === "get_storage_stats") return LIBRARY_STATS;
      if (method === "sync_status") return { folder: "/home/me/Dropbox" };
      return {};
    }),
  };
  const dialog = {
    showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ["/picked/one.epub"] })),
  };
  const shell = { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") };
  const clipboard = { writeText: vi.fn() };
  const hardcover = {
    status: vi.fn(async () => ({ enabled: false, signedIn: false, username: null, error: null })),
    signIn: vi.fn(async () => ({ enabled: true, signedIn: true, username: "Reader", error: null })),
    signOut: vi.fn(async () => ({ enabled: true, signedIn: false, username: null, error: null })),
    matchBook: vi.fn(async (): Promise<{ outcome: "not-found" }> => ({ outcome: "not-found" })),
    searchBooks: vi.fn(async () => ({ candidates: [] })),
    acceptMatch: vi.fn(async () => ({})),
    pasteLink: vi.fn(async () => ({})),
    readUserBook: vi.fn(async () => null),
    setRating: vi.fn(async () => ({ rating: null, status: null })),
    readComparison: vi.fn(async () => ({}) as never),
    applyMetadata: vi.fn(async () => ({}) as never),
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

describe("storage report channel (data-management spec)", () => {
  it("returns the report shape to the application page", async () => {
    const { handlers, sidecar } = harness();
    const handler = handlers.get(IPC_CHANNELS.storageReport);
    const report = (await handler!(senderEvent(ALLOWED) as never)) as StorageReport;
    expect(report.roots.map((root) => root.id)).toEqual(["app-data", "app-config"]);
    for (const root of report.roots) {
      expect(typeof root.label).toBe("string");
      expect(typeof root.path).toBe("string");
      expect(typeof root.sizeBytes).toBe("number");
      expect(Array.isArray(root.entries)).toBe(true);
    }
    expect(sidecar.call).toHaveBeenCalledWith("get_storage_stats");
    expect(report.bookLocations).toEqual(LIBRARY_STATS.locations);
    expect(report.bookTotalBytes).toBe(LIBRARY_STATS.bookTotalBytes);
    expect(report.catalog).toEqual(LIBRARY_STATS.catalog);
  });

  it("opens a root by id and rejects a renderer-supplied path", async () => {
    const { handlers, shell } = harness();
    const handler = handlers.get(IPC_CHANNELS.openDataFolder);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, "app-config");
    expect(shell.openPath).toHaveBeenCalledWith(STORAGE_DIRS.configDir);

    shell.openPath.mockClear();
    await expect(handler!(senderEvent(ALLOWED) as never, "/etc/passwd")).rejects.toThrow(
      /data folder id/,
    );
    await expect(handler!(senderEvent(ALLOWED) as never, "app-data/../app-config")).rejects.toThrow(
      /data folder id/,
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});

describe("open library location channel (data-management spec)", () => {
  it("resolves a watched location by id and rejects a renderer-supplied path", async () => {
    const { handlers, shell } = harness();
    const handler = handlers.get(IPC_CHANNELS.openLibraryLocation);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, 1);
    expect(shell.openPath).toHaveBeenCalledWith("/books");

    shell.openPath.mockClear();
    await expect(handler!(senderEvent(ALLOWED) as never, "/books")).rejects.toThrow(
      /library location id/,
    );
    await expect(handler!(senderEvent(ALLOWED) as never, 0)).rejects.toThrow(/library location id/);
    await expect(handler!(senderEvent(ALLOWED) as never, 99)).rejects.toThrow(
      /no library location 99/,
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});

describe("open sync folder channel (data-management spec)", () => {
  it("opens the folder the sidecar reports and ignores renderer arguments", async () => {
    const { handlers, shell } = harness();
    const handler = handlers.get(IPC_CHANNELS.openSyncFolder);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, "/etc/passwd");
    expect(shell.openPath).toHaveBeenCalledWith("/home/me/Dropbox");
  });

  it("rejects when sync is not connected", async () => {
    const handlers = new Map<string, IpcHandler>();
    const sidecar = { call: vi.fn(async () => ({ folder: null })) };
    const shell = { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") };
    registerIpcHandlers((channel, handler) => handlers.set(channel, handler), {
      sidecar,
      issued: new IssuedPaths(),
      dialog: { showOpenDialog: vi.fn() },
      shell,
      clipboard: { writeText: vi.fn() },
      hardcover: {
        status: vi.fn(),
        signIn: vi.fn(),
        signOut: vi.fn(),
        matchBook: vi.fn(),
        searchBooks: vi.fn(),
        acceptMatch: vi.fn(),
        pasteLink: vi.fn(),
        readUserBook: vi.fn(),
        setRating: vi.fn(),
        readComparison: vi.fn(),
        applyMetadata: vi.fn(),
      },
      storageDirs: STORAGE_DIRS,
      debugIpc: false,
    });
    const handler = handlers.get(IPC_CHANNELS.openSyncFolder)!;
    await expect(handler(senderEvent(ALLOWED) as never)).rejects.toThrow(/not connected/);
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});

describe("copy data path channel (data-management spec)", () => {
  it("copies a root by id and rejects a renderer-supplied path", async () => {
    const { handlers, clipboard } = harness();
    const handler = handlers.get(IPC_CHANNELS.copyDataPath);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, "app-config");
    expect(clipboard.writeText).toHaveBeenCalledWith(STORAGE_DIRS.configDir);

    clipboard.writeText.mockClear();
    await expect(handler!(senderEvent(ALLOWED) as never, "/etc/passwd")).rejects.toThrow(
      /data folder id/,
    );
    await expect(handler!(senderEvent(ALLOWED) as never, "app-data/../app-config")).rejects.toThrow(
      /data folder id/,
    );
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});

describe("copy library location path channel (data-management spec)", () => {
  it("copies a watched location by id and rejects a renderer-supplied path", async () => {
    const { handlers, clipboard } = harness();
    const handler = handlers.get(IPC_CHANNELS.copyLibraryLocationPath);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, 1);
    expect(clipboard.writeText).toHaveBeenCalledWith("/books");

    clipboard.writeText.mockClear();
    await expect(handler!(senderEvent(ALLOWED) as never, "/books")).rejects.toThrow(
      /library location id/,
    );
    await expect(handler!(senderEvent(ALLOWED) as never, 0)).rejects.toThrow(/library location id/);
    await expect(handler!(senderEvent(ALLOWED) as never, 99)).rejects.toThrow(
      /no library location 99/,
    );
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});

describe("copy text channel (X-4: renderer clipboard writes are denied)", () => {
  it("writes a bounded string and rejects anything else", async () => {
    const { handlers, clipboard } = harness();
    const handler = handlers.get(IPC_CHANNELS.copyText);
    expect(handler).toBeDefined();

    await handler!(senderEvent(ALLOWED) as never, '{"generatedAt":"2026-10-31"}');
    expect(clipboard.writeText).toHaveBeenCalledWith('{"generatedAt":"2026-10-31"}');

    clipboard.writeText.mockClear();
    await expect(handler!(senderEvent(ALLOWED) as never, "")).rejects.toThrow(/requires text/);
    await expect(handler!(senderEvent(ALLOWED) as never, 42)).rejects.toThrow(/requires text/);
    await expect(handler!(senderEvent(ALLOWED) as never, null)).rejects.toThrow(/requires text/);
    await expect(
      handler!(senderEvent(ALLOWED) as never, "x".repeat(MAX_CLIPBOARD_TEXT_BYTES + 1)),
    ).rejects.toThrow(/too large/);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});

describe("cache clear channel (data-management spec)", () => {
  let dataDir: string;
  let configDir: string;

  function write(filePath: string, bytes: number): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.alloc(bytes, 1));
  }

  async function clear(dirs: StorageDirs): Promise<number> {
    const { handlers } = harness(dirs);
    const handler = handlers.get(IPC_CHANNELS.clearCache);
    expect(handler).toBeDefined();
    return (await handler!(senderEvent(ALLOWED) as never)) as number;
  }

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "clear-data-"));
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), "clear-config-"));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it("removes only the browser caches and GPU marker and frees their bytes", async () => {
    write(path.join(configDir, "Cache", "a"), 400);
    write(path.join(configDir, "GPUCache", "b"), 100);
    write(path.join(configDir, "Preferences"), 7);
    write(path.join(configDir, "Local Storage", "state"), 8);
    write(path.join(dataDir, "exoshelf.db"), 1000);
    write(path.join(dataDir, "exoshelf.db-wal"), 40);
    write(path.join(dataDir, "covers", "cover.png"), 300);
    write(path.join(dataDir, GPU_FALLBACK_MARKER), 5);
    write(path.join(dataDir, "book.epub"), 500);

    const freed = await clear({ dataDir, configDir });

    expect(freed).toBe(505);
    expect(fs.existsSync(path.join(configDir, "Cache"))).toBe(false);
    expect(fs.existsSync(path.join(configDir, "GPUCache"))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, GPU_FALLBACK_MARKER))).toBe(false);

    expect(fs.existsSync(path.join(configDir, "Preferences"))).toBe(true);
    expect(fs.existsSync(path.join(configDir, "Local Storage", "state"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "exoshelf.db"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "exoshelf.db-wal"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "covers", "cover.png"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "book.epub"))).toBe(true);
  });

  it("refuses a cache target that is a symlink out of the root", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "clear-outside-"));
    write(path.join(outside, "secret"), 9999);
    try {
      fs.symlinkSync(outside, path.join(configDir, "Cache"), "dir");
    } catch {
      fs.rmSync(outside, { recursive: true, force: true });
      return;
    }
    try {
      const freed = await clear({ dataDir, configDir });
      expect(freed).toBe(0);
      expect(fs.existsSync(path.join(outside, "secret"))).toBe(true);
      expect(fs.existsSync(path.join(configDir, "Cache"))).toBe(true);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("does not follow a symlink planted inside a cache directory", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "clear-outside-"));
    write(path.join(outside, "secret"), 9999);
    write(path.join(configDir, "Cache", "real"), 100);
    try {
      fs.symlinkSync(path.join(outside, "secret"), path.join(configDir, "Cache", "link"));
    } catch {
      fs.rmSync(outside, { recursive: true, force: true });
      return;
    }
    try {
      const freed = await clear({ dataDir, configDir });
      expect(freed).toBe(100);
      expect(fs.existsSync(path.join(configDir, "Cache"))).toBe(false);
      expect(fs.existsSync(path.join(outside, "secret"))).toBe(true);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
