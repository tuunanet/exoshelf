import path from "node:path";

import {
  IPC_CHANNELS,
  MAX_CLIPBOARD_TEXT_BYTES,
  isAllowedSenderUrl,
  isBookUid,
  isStorageRootId,
  isValidBookId,
  isValidLibraryLocationId,
  isValidTrashId,
} from "../shared/pathSchema";
import { IssuedPaths, validateInvokeParams } from "./ipcPolicy";
import { Sidecar, SidecarError } from "./sidecar";
import { clearAppCache } from "./clearCache";
import { buildStorageReport, type StorageDirs } from "./storageSizing";
import type {
  HardcoverAcceptRequest,
  HardcoverMatchRequest,
  HardcoverPasteRequest,
  HardcoverRatingRequest,
  HardcoverSearchRequest,
  HardcoverStatusRequest,
  HardcoverStatusValue,
  HardcoverUserBookRequest,
} from "../shared/hardcoverRequests";
import { STATUS_ID_BY_SLUG } from "./hardcoverConstants";
import type { HardcoverStatus } from "../shared/hardcoverStatus";
import type { LibraryStorageStats } from "../shared/storageReport";
import type {
  HardcoverCandidate,
  HardcoverMatchOutcome,
  HardcoverUserBook,
} from "../shared/hardcoverMatch";
import type {
  HardcoverApplyMetadataRequest,
  HardcoverBookMetadata,
  HardcoverComparison,
  HardcoverComparisonRequest,
} from "../shared/hardcoverCompare";
import { matchMetadataForm } from "./hardcoverMetadataParams";
import {
  isHardcoverRebuildCancelRequest,
  isHardcoverRebuildPreviewRequest,
  type HardcoverRebuildCancelRequest,
  type HardcoverRebuildPreview,
  type HardcoverRebuildPreviewRequest,
} from "../shared/hardcoverRebuild";

/**
 * The renderer-facing ipcMain handlers (docs/ARCHITECTURE.md, issue #84):
 * `exoshelf:invoke`, the native dialogs, and reveal. Registration and the
 * native surfaces are injected so the wiring is unit-testable without
 * Electron. Every channel a publication frame can reach checks the sender
 * first (T-6): the preload bridge is exposed to sandboxed EPUB frames, so
 * a hostile book must not pop native dialogs or reveal stored paths.
 */

/** The native dialog surface the handlers use; injected from the main process. */
export interface NativeDialogSurface {
  showOpenDialog(options: {
    title: string;
    properties: Array<"openFile" | "openDirectory" | "multiSelections">;
    filters?: { name: string; extensions: string[] }[];
    defaultPath?: string;
  }): Promise<{ canceled: boolean; filePaths: string[] }>;
}

/** The native shell surface the handlers use; injected from the main process. */
export interface NativeShellSurface {
  showItemInFolder(fullPath: string): void;
  openPath(fullPath: string): Promise<string>;
}

/** The native clipboard surface the handlers use; injected from the main process. */
export interface NativeClipboardSurface {
  writeText(text: string): void;
}

/** The Hardcover adapter surface, whose network and tokens stay in main. */
export interface HardcoverSurface {
  status(): Promise<HardcoverStatus>;
  signIn(): Promise<HardcoverStatus>;
  signOut(): Promise<HardcoverStatus>;
  confirmAccount(): Promise<HardcoverStatus>;
  declineAccount(): Promise<HardcoverStatus>;
  matchBook(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome>;
  searchBooks(request: HardcoverSearchRequest): Promise<{ candidates: HardcoverCandidate[] }>;
  acceptMatch(request: HardcoverAcceptRequest): Promise<Record<string, never>>;
  pasteLink(request: HardcoverPasteRequest): Promise<Record<string, never>>;
  readUserBook(request: HardcoverUserBookRequest): Promise<HardcoverUserBook | null>;
  setRating(request: HardcoverRatingRequest): Promise<HardcoverUserBook>;
  setStatus(request: HardcoverStatusRequest): Promise<HardcoverUserBook>;
  readComparison(request: HardcoverComparisonRequest): Promise<HardcoverComparison>;
  applyMetadata(request: HardcoverApplyMetadataRequest): Promise<HardcoverBookMetadata>;
  rebuildPreview(request: HardcoverRebuildPreviewRequest): Promise<HardcoverRebuildPreview>;
  rebuildCancel(request: HardcoverRebuildCancelRequest): Promise<boolean>;
}

/** Minimal sender view of the Electron IPC event. */
export interface SenderEvent {
  readonly senderFrame?: { readonly url: string } | null;
}

export type IpcHandler = (event: SenderEvent, ...args: unknown[]) => unknown;

export interface IpcHandlerDeps {
  sidecar: Pick<Sidecar, "call">;
  issued: IssuedPaths;
  dialog: NativeDialogSurface;
  shell: NativeShellSurface;
  clipboard: NativeClipboardSurface;
  hardcover: HardcoverSurface;
  storageDirs: StorageDirs;
  debugIpc: boolean;
  debugLog?: (line: string) => void;
}

/** The sender must be the application page, on every channel (T-6). */
function requireAppSender(event: SenderEvent): void {
  const senderUrl = event.senderFrame?.url ?? "";
  if (!isAllowedSenderUrl(senderUrl, process.env.VITE_DEV_SERVER_URL)) {
    throw new SidecarError("sender is not the application page");
  }
}

/** Matching params are checked here too: the Path-B channels skip ipcPolicy. */
function matchParams(request: unknown): Record<string, unknown> {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    throw new SidecarError("params must be an object");
  }
  return request as Record<string, unknown>;
}

function matchBookUid(value: unknown): string {
  if (!isBookUid(value)) throw new SidecarError("invalid bookUid");
  return value;
}

function matchText(value: unknown, label: string, maxLength: number, allowEmpty: boolean): string {
  if (
    typeof value !== "string" ||
    value.length > maxLength ||
    (!allowEmpty && value.trim().length === 0)
  ) {
    throw new SidecarError(`invalid ${label}`);
  }
  return value;
}

function matchNullableText(value: unknown, label: string, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  return matchText(value, label, maxLength, true);
}

function hardcoverBookId(value: unknown): number {
  if (!isValidBookId(value)) throw new SidecarError("invalid hardcoverBookId");
  return value;
}

/** A half-star 0–5; 0 and omitted both mean "clear". */
function matchRating(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 5 ||
    !Number.isInteger(value * 2)
  ) {
    throw new SidecarError("invalid rating");
  }
  return value === 0 ? null : value;
}

/** One of the five canonical slugs the status picker sends; nothing else. */
function matchStatus(value: unknown): HardcoverStatusValue {
  if (typeof value !== "string" || !(value in STATUS_ID_BY_SLUG)) {
    throw new SidecarError("invalid status");
  }
  return value as HardcoverStatusValue;
}

/**
 * Title and starting folder for a book-file pick. With a trash entry id,
 * main resolves the entry itself (the reveal pattern): the renderer names
 * ids, never filesystem paths. An id that no longer resolves, or an entry
 * without a known path, falls back to the plain dialog — some Linux
 * desktops hide dialog titles and older portal choosers ignore the
 * starting folder, so the row and the in-app dialog carry the meaning.
 */
async function bookFileDialogOptions(
  sidecar: Pick<Sidecar, "call">,
  trashId: unknown,
): Promise<{ title: string; defaultPath?: string }> {
  const plain = { title: "Locate the book file" };
  if (trashId === undefined) return plain;
  if (!isValidTrashId(trashId)) {
    throw new SidecarError("book-file picker requires a trash entry id");
  }
  const trash = (await sidecar.call("list_book_trash")) as Array<{
    id: number;
    title: string | null;
    lastKnownPath: string | null;
  }>;
  const entry = trash.find((candidate) => candidate.id === trashId);
  if (!entry) return plain;
  return {
    title: entry.title ? `Locate the file for "${entry.title}"` : plain.title,
    ...(entry.lastKnownPath ? { defaultPath: path.dirname(entry.lastKnownPath) } : {}),
  };
}

/** Register the invoke, dialog, reveal, and storage handlers on `register`. */
export function registerIpcHandlers(
  register: (channel: string, handler: IpcHandler) => void,
  deps: IpcHandlerDeps,
): void {
  const { sidecar, issued, dialog, shell, clipboard, hardcover, storageDirs, debugIpc, debugLog } =
    deps;

  register(IPC_CHANNELS.invoke, async (event, method: unknown, params: unknown) => {
    requireAppSender(event);
    if (typeof method !== "string") {
      throw new SidecarError(`method not allowed: ${String(method)}`);
    }
    try {
      validateInvokeParams(method, params, issued);
    } catch (error) {
      throw new SidecarError((error as Error).message);
    }
    if (debugIpc) {
      debugLog?.(`ipc ${method}`);
      console.log(`[ipc] ${method}`);
    }
    return sidecar.call(method, params as Record<string, unknown>);
  });

  register(IPC_CHANNELS.dialog, async (event, kind: unknown, trashId: unknown) => {
    requireAppSender(event);
    if (kind === "directory") {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        title: "Choose a folder to import. Folders stay in sync until you unwatch them in Settings",
      });
      const picked = result.filePaths[0];
      if (result.canceled || picked === undefined) return null;
      issued.issue("directory", picked);
      return picked;
    }
    if (kind === "sync-folder") {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        title: "Choose the folder your cloud client keeps in sync",
      });
      const picked = result.filePaths[0];
      if (result.canceled || picked === undefined) return null;
      issued.issue("sync-folder", picked);
      return picked;
    }
    if (kind === "book-file") {
      const options = await bookFileDialogOptions(sidecar, trashId);
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        ...options,
        filters: [{ name: "Ebooks", extensions: ["epub", "pdf"] }],
      });
      const picked = result.filePaths[0];
      if (result.canceled || picked === undefined) return null;
      issued.issue("book-file", picked);
      return picked;
    }
    if (kind === "book-files") {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
        title: "Choose book files to import",
        filters: [{ name: "Ebooks", extensions: ["epub", "pdf"] }],
      });
      if (result.canceled) return [];
      for (const filePath of result.filePaths) issued.issue("book-files", filePath);
      return result.filePaths;
    }
    if (kind === "cover-image") {
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        title: "Choose a cover image",
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
      });
      const picked = result.filePaths[0];
      if (result.canceled || picked === undefined) return null;
      issued.issue("cover-image", picked);
      return picked;
    }
    throw new SidecarError(`unknown dialog kind: ${String(kind)}`);
  });

  register(IPC_CHANNELS.reveal, async (event, bookId: unknown) => {
    requireAppSender(event);
    if (!isValidBookId(bookId)) {
      throw new SidecarError("reveal requires a book id");
    }
    const books = (await sidecar.call("list_books")) as Array<{ id: number; path: string }>;
    const book = books.find((candidate) => candidate.id === bookId);
    if (!book) {
      throw new SidecarError(`no book ${bookId}`);
    }
    shell.showItemInFolder(book.path);
  });

  register(IPC_CHANNELS.storageReport, async (event) => {
    requireAppSender(event);
    const library = (await sidecar.call("get_storage_stats")) as LibraryStorageStats;
    return buildStorageReport(storageDirs, library);
  });

  register(IPC_CHANNELS.openDataFolder, async (event, rootId: unknown) => {
    requireAppSender(event);
    // The renderer names an id; main resolves the real path, never accepts one.
    if (!isStorageRootId(rootId)) {
      throw new SidecarError("open requires a known data folder id");
    }
    const target = rootId === "app-data" ? storageDirs.dataDir : storageDirs.configDir;
    await shell.openPath(target);
  });

  register(IPC_CHANNELS.openLibraryLocation, async (event, locationId: unknown) => {
    requireAppSender(event);
    if (!isValidLibraryLocationId(locationId)) {
      throw new SidecarError("open requires a known library location id");
    }
    const library = (await sidecar.call("get_storage_stats")) as LibraryStorageStats;
    const location = library.locations.find((candidate) => candidate.id === locationId);
    if (!location) {
      throw new SidecarError(`no library location ${locationId}`);
    }
    await shell.openPath(location.path);
  });

  register(IPC_CHANNELS.openSyncFolder, async (event) => {
    requireAppSender(event);
    const status = (await sidecar.call("sync_status")) as { folder?: string | null };
    if (!status.folder) {
      throw new SidecarError("sync is not connected");
    }
    await shell.openPath(status.folder);
  });

  register(IPC_CHANNELS.clearCache, async (event) => {
    requireAppSender(event);
    // Only regenerable caches and the GPU marker; containment is enforced in
    // the module against the two resolved roots.
    return clearAppCache(storageDirs);
  });

  register(IPC_CHANNELS.hardcoverStatus, async (event) => {
    requireAppSender(event);
    return hardcover.status();
  });

  register(IPC_CHANNELS.hardcoverSignIn, async (event) => {
    requireAppSender(event);
    return hardcover.signIn();
  });

  register(IPC_CHANNELS.hardcoverSignOut, async (event) => {
    requireAppSender(event);
    return hardcover.signOut();
  });

  register(IPC_CHANNELS.hardcoverConfirmAccount, async (event) => {
    requireAppSender(event);
    return hardcover.confirmAccount();
  });

  register(IPC_CHANNELS.hardcoverDeclineAccount, async (event) => {
    requireAppSender(event);
    return hardcover.declineAccount();
  });

  register(IPC_CHANNELS.hardcoverMatchBook, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.matchBook({
      bookUid: matchBookUid(params.bookUid),
      isbn: matchNullableText(params.isbn, "isbn", 32),
      title: matchText(params.title, "title", 500, false),
      author: matchNullableText(params.author, "author", 300),
    } satisfies HardcoverMatchRequest);
  });

  register(IPC_CHANNELS.hardcoverSearchBooks, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.searchBooks({
      title: matchText(params.title, "title", 500, false),
      author: matchText(params.author, "author", 300, true),
    } satisfies HardcoverSearchRequest);
  });

  register(IPC_CHANNELS.hardcoverAcceptMatch, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.acceptMatch({
      bookUid: matchBookUid(params.bookUid),
      hardcoverBookId: hardcoverBookId(params.hardcoverBookId),
    } satisfies HardcoverAcceptRequest);
  });

  register(IPC_CHANNELS.hardcoverPasteLink, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.pasteLink({
      bookUid: matchBookUid(params.bookUid),
      url: matchText(params.url, "url", 2048, false),
    } satisfies HardcoverPasteRequest);
  });

  register(IPC_CHANNELS.hardcoverReadUserBook, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.readUserBook({
      bookUid: matchBookUid(params.bookUid),
      hardcoverBookId: hardcoverBookId(params.hardcoverBookId),
    } satisfies HardcoverUserBookRequest);
  });

  register(IPC_CHANNELS.hardcoverSetRating, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.setRating({
      bookUid: matchBookUid(params.bookUid),
      rating: matchRating(params.rating),
    } satisfies HardcoverRatingRequest);
  });

  register(IPC_CHANNELS.hardcoverSetStatus, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.setStatus({
      bookUid: matchBookUid(params.bookUid),
      status: matchStatus(params.status),
    } satisfies HardcoverStatusRequest);
  });

  register(IPC_CHANNELS.hardcoverReadComparison, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    return hardcover.readComparison({
      bookUid: matchBookUid(params.bookUid),
      hardcoverBookId: hardcoverBookId(params.hardcoverBookId),
    } satisfies HardcoverComparisonRequest);
  });

  register(IPC_CHANNELS.hardcoverApplyMetadata, async (event, request: unknown) => {
    requireAppSender(event);
    const params = matchParams(request);
    if (!isValidBookId(params.bookId)) throw new SidecarError("invalid bookId");
    if (typeof params.applyCover !== "boolean") {
      throw new SidecarError("invalid applyCover");
    }
    return hardcover.applyMetadata({
      bookId: params.bookId,
      bookUid: matchBookUid(params.bookUid),
      form: matchMetadataForm(params.form),
      applyCover: params.applyCover,
    } satisfies HardcoverApplyMetadataRequest);
  });

  register(IPC_CHANNELS.hardcoverRebuildPreview, async (event, request: unknown) => {
    requireAppSender(event);
    if (!isHardcoverRebuildPreviewRequest(request)) {
      throw new SidecarError("invalid rebuild preview request");
    }
    return hardcover.rebuildPreview({
      confirmedSourceAccountId: request.confirmedSourceAccountId ?? null,
    });
  });

  register(IPC_CHANNELS.hardcoverRebuildCancel, async (event, request: unknown) => {
    requireAppSender(event);
    if (!isHardcoverRebuildCancelRequest(request)) {
      throw new SidecarError("invalid rebuild cancel request");
    }
    return hardcover.rebuildCancel({ previewId: request.previewId });
  });

  register(IPC_CHANNELS.copyDataPath, async (event, rootId: unknown) => {
    requireAppSender(event);
    if (!isStorageRootId(rootId)) {
      throw new SidecarError("copy requires a known data folder id");
    }
    const target = rootId === "app-data" ? storageDirs.dataDir : storageDirs.configDir;
    clipboard.writeText(target);
  });

  register(IPC_CHANNELS.copyLibraryLocationPath, async (event, locationId: unknown) => {
    requireAppSender(event);
    if (!isValidLibraryLocationId(locationId)) {
      throw new SidecarError("copy requires a known library location id");
    }
    const library = (await sidecar.call("get_storage_stats")) as LibraryStorageStats;
    const location = library.locations.find((candidate) => candidate.id === locationId);
    if (!location) {
      throw new SidecarError(`no library location ${locationId}`);
    }
    clipboard.writeText(location.path);
  });

  register(IPC_CHANNELS.copyText, async (event, text: unknown) => {
    requireAppSender(event);
    // The renderer's clipboard API is denied by the permission policy (X-4),
    // so text copies ride this channel; only a bounded string crosses.
    if (typeof text !== "string" || text.length === 0) {
      throw new SidecarError("copy requires text");
    }
    if (Buffer.byteLength(text, "utf8") > MAX_CLIPBOARD_TEXT_BYTES) {
      throw new SidecarError("copy text too large");
    }
    clipboard.writeText(text);
  });
}
