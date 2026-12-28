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
import { makeHardcoverStatus } from "../factories";

/**
 * What each registered channel does once the sender is admitted: the
 * sidecar-backed data-management channels, the clipboard, and the cache
 * clear. Sender gating itself lives in `ipcHandlers.test.ts`.
 */

const ALLOWED = "app://bundle/index.html";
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

function senderEvent(url: string): { senderFrame: { url: string } } {
  return { senderFrame: { url } };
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
        confirmAccount: vi.fn(),
        declineAccount: vi.fn(),
        matchBook: vi.fn(),
        searchBooks: vi.fn(),
        acceptMatch: vi.fn(),
        pasteLink: vi.fn(),
        readUserBook: vi.fn(),
        setRating: vi.fn(),
        setStatus: vi.fn(),
        readComparison: vi.fn(),
        applyMetadata: vi.fn(),
        rebuildPreview: vi.fn(),
        rebuildCancel: vi.fn(),
        rebuildApply: vi.fn(),
        recoveryConsent: vi.fn(),
        recoveryGrant: vi.fn(),
        recoveryRevoke: vi.fn(),
        recoveryRun: vi.fn(),
        recoveryApprove: vi.fn(),
        recoveryRetry: vi.fn(),
        recoveryConfirmSource: vi.fn(),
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
