import { contextBridge, ipcRenderer, webUtils } from "electron";

import {
  IPC_CHANNELS,
  isStorageRootId,
  isValidBookFormat,
  isValidBookId,
  isValidLibraryLocationId,
  isValidTrashId,
} from "../shared/pathSchema";
import type {
  HardcoverAcceptRequest,
  HardcoverMatchRequest,
  HardcoverPasteRequest,
  HardcoverRatingRequest,
  HardcoverSearchRequest,
  HardcoverStatusRequest,
  HardcoverUserBookRequest,
} from "../shared/hardcoverRequests";
import type {
  HardcoverCandidate,
  HardcoverMatchOutcome,
  HardcoverUserBook,
} from "../shared/hardcoverMatch";
import type { HardcoverRecoveryConsent, HardcoverStatus } from "../shared/hardcoverStatus";
import type {
  HardcoverApplyMetadataRequest,
  HardcoverBookMetadata,
  HardcoverComparison,
  HardcoverComparisonRequest,
} from "../shared/hardcoverCompare";
import type { StorageReport } from "../shared/storageReport";
import {
  isHardcoverRebuildApplyRequest,
  isHardcoverRebuildCancelRequest,
  isHardcoverRebuildPreviewRequest,
  type HardcoverRebuildApplyRequest,
  type HardcoverRebuildApplyResult,
  type HardcoverRebuildCancelRequest,
  type HardcoverRebuildCancelResult,
  type HardcoverRebuildPreview,
  type HardcoverRebuildPreviewRequest,
} from "../shared/hardcoverRebuild";
import {
  isHardcoverRecoveryBookRequest,
  isHardcoverRecoveryRetryRequest,
  isHardcoverRecoverySourceRequest,
  type HardcoverRecoveryBookRequest,
  type HardcoverRecoveryRunState,
  type HardcoverRecoverySourceRequest,
} from "../shared/hardcoverRecoveryRun";

/**
 * The preload bridge (docs/ARCHITECTURE.md): the renderer's entire view of
 * the outside world. contextIsolation is on, the sandbox is on, and this
 * surface is explicitly enumerated — no raw ipcRenderer passthrough, no
 * arbitrary method names. Arguments to identity-bearing calls are validated
 * against the shared path/query schema before they ever reach the main
 * process. The renderer-side typed wrappers live in
 * `frontend/src/lib/bridge.ts`.
 */

const api = {
  /** One whitelisted JSON-RPC call to the Rust service. */
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown> {
    return ipcRenderer.invoke(IPC_CHANNELS.invoke, method, params ?? {});
  },

  /**
   * Subscribe to a service event (`library-changed`, `import-progress`).
   * Main sends `{channel, name, payload}`; only the payload of the requested
   * name is forwarded. Returns the unsubscribe function.
   */
  onEvent(name: string, callback: (payload: unknown) => void): () => void {
    const listener = (_event: unknown, eventName: string, payload: unknown): void => {
      if (eventName === name) callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.event, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.event, listener);
  },

  /** Native folder picker; null when cancelled. */
  pickDirectory(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.dialog, "directory");
  },

  /** Native picker for the cloud-sync folder; null when cancelled. */
  pickSyncFolder(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.dialog, "sync-folder");
  },

  /**
   * Native single-file picker; null when cancelled. With a trash entry id,
   * main resolves the entry itself: the dialog names the book and opens in
   * its last known folder, and the renderer never names a path.
   */
  pickBookFile(trashId?: number): Promise<string | null> {
    if (trashId !== undefined && !isValidTrashId(trashId)) {
      return Promise.reject(new TypeError(`invalid trash entry id: ${String(trashId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.dialog, "book-file", trashId);
  },

  /** Native multi-file picker (Import Files…); empty when cancelled. */
  pickBookFiles(): Promise<string[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.dialog, "book-files");
  },

  /** Native image picker for cover overrides; null when cancelled. */
  pickCoverImage(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.dialog, "cover-image");
  },

  /** Reveal a stored book's file in the system file manager (by book id). */
  revealBook(bookId: number): Promise<void> {
    if (!isValidBookId(bookId)) {
      return Promise.reject(new TypeError(`invalid book id: ${String(bookId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.reveal, bookId);
  },

  /** App-owned storage report (data root, config root, sizes). */
  storageReport(): Promise<StorageReport> {
    return ipcRenderer.invoke(IPC_CHANNELS.storageReport) as Promise<StorageReport>;
  },

  /** Open one app-owned storage root in the system file manager, by stable id. */
  openDataFolder(rootId: string): Promise<void> {
    if (!isStorageRootId(rootId)) {
      return Promise.reject(new TypeError(`invalid data folder id: ${String(rootId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.openDataFolder, rootId);
  },

  /** Open one watched library location in the system file manager, by id. */
  openLibraryLocation(locationId: number): Promise<void> {
    if (!isValidLibraryLocationId(locationId)) {
      return Promise.reject(new TypeError(`invalid library location id: ${String(locationId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.openLibraryLocation, locationId);
  },

  /** Open the connected cloud-sync folder. The renderer never passes a path. */
  openSyncFolder(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.openSyncFolder);
  },

  /** Copy one app-owned storage root's path to the clipboard, by stable id. */
  copyDataPath(rootId: string): Promise<void> {
    if (!isStorageRootId(rootId)) {
      return Promise.reject(new TypeError(`invalid data folder id: ${String(rootId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.copyDataPath, rootId);
  },

  /** Copy one watched library location's path to the clipboard, by id. */
  copyLibraryLocationPath(locationId: number): Promise<void> {
    if (!isValidLibraryLocationId(locationId)) {
      return Promise.reject(new TypeError(`invalid library location id: ${String(locationId)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.copyLibraryLocationPath, locationId);
  },

  /**
   * Copy renderer-formatted text to the native clipboard. The renderer's
   * own `navigator.clipboard` write is denied by the permission policy
   * (X-4), so every text copy goes through main.
   */
  copyText(text: string): Promise<void> {
    if (typeof text !== "string" || text.length === 0) {
      return Promise.reject(new TypeError(`invalid clipboard text: ${String(text)}`));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.copyText, text);
  },

  /** Remove the regenerable browser caches and GPU marker; resolves bytes freed. */
  clearCache(): Promise<number> {
    return ipcRenderer.invoke(IPC_CHANNELS.clearCache) as Promise<number>;
  },

  /** Per-device Hardcover switch, sign-in state, and the last connection error. */
  hardcoverStatus(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverStatus) as Promise<HardcoverStatus>;
  },

  /** Open the system browser for Hardcover Authorization Code + PKCE. */
  hardcoverSignIn(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverSignIn) as Promise<HardcoverStatus>;
  },

  /** Forget the Hardcover token and account name on this device. */
  hardcoverSignOut(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverSignOut) as Promise<HardcoverStatus>;
  },

  /** Confirm the one-time legacy prompt: this account owns the held work. */
  hardcoverConfirmAccount(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverConfirmAccount) as Promise<HardcoverStatus>;
  },

  /** Decline the one-time legacy prompt: the held work stays held. */
  hardcoverDeclineAccount(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverDeclineAccount) as Promise<HardcoverStatus>;
  },

  /** Build a read-only rebuild preview; main owns all evidence and actions. */
  hardcoverRebuildPreview(
    request: HardcoverRebuildPreviewRequest,
  ): Promise<HardcoverRebuildPreview> {
    if (!isHardcoverRebuildPreviewRequest(request)) {
      return Promise.reject(new TypeError("invalid rebuild preview request"));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverRebuildPreview, {
      confirmedSourceAccountId: request.confirmedSourceAccountId ?? null,
    }) as Promise<HardcoverRebuildPreview>;
  },

  /** Drop one main-owned preview without any remote or local write. */
  hardcoverRebuildCancel(
    request: HardcoverRebuildCancelRequest,
  ): Promise<HardcoverRebuildCancelResult> {
    if (!isHardcoverRebuildCancelRequest(request)) {
      return Promise.reject(new TypeError("invalid rebuild cancel request"));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverRebuildCancel, {
      previewId: request.previewId,
    }) as Promise<HardcoverRebuildCancelResult>;
  },

  /** Approve the summarized changes of one preview; main rechecks and writes. */
  hardcoverRebuildApply(
    request: HardcoverRebuildApplyRequest,
  ): Promise<HardcoverRebuildApplyResult> {
    if (!isHardcoverRebuildApplyRequest(request)) {
      return Promise.reject(new TypeError("invalid rebuild apply request"));
    }
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverRebuildApply, {
      previewId: request.previewId,
    }) as Promise<HardcoverRebuildApplyResult>;
  },

  /** The recorded recovery consent, whoever pair it names (exoshelf-8sfi.6.1). */
  hardcoverRecoveryConsent(): Promise<HardcoverRecoveryConsent | null> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryConsent,
    ) as Promise<HardcoverRecoveryConsent | null>;
  },

  /** Grant recovery consent for the live pair and start the hands-off run. */
  hardcoverRecoveryConsentGrant(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryConsentGrant,
    ) as Promise<HardcoverStatus>;
  },

  /** Revoke recovery consent: any run stops and nothing applies again. */
  hardcoverRecoveryConsentRevoke(): Promise<HardcoverStatus> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryConsentRevoke,
    ) as Promise<HardcoverStatus>;
  },

  /** The recovery run so far, for a reattaching run view. */
  hardcoverRecoveryRun(): Promise<HardcoverRecoveryRunState | null> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryRun,
    ) as Promise<HardcoverRecoveryRunState | null>;
  },

  /** The reader's explicit approval to add one named book back. */
  hardcoverRecoveryApprove(
    request: HardcoverRecoveryBookRequest,
  ): Promise<HardcoverRecoveryRunState | null> {
    if (!isHardcoverRecoveryBookRequest(request)) {
      return Promise.reject(new TypeError("invalid recovery approval request"));
    }
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryApprove,
      request,
    ) as Promise<HardcoverRecoveryRunState | null>;
  },

  /** Re-check and re-apply one named book, or every outstanding gap. */
  hardcoverRecoveryRetry(
    request?: HardcoverRecoveryBookRequest,
  ): Promise<HardcoverRecoveryRunState | null> {
    const body = request ?? {};
    if (!isHardcoverRecoveryRetryRequest(body)) {
      return Promise.reject(new TypeError("invalid recovery retry request"));
    }
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryRetry,
      body,
    ) as Promise<HardcoverRecoveryRunState | null>;
  },

  /** Confirm the source account for cached statuses and re-run the comparison. */
  hardcoverRecoveryConfirmSource(
    request: HardcoverRecoverySourceRequest,
  ): Promise<HardcoverRecoveryRunState | null> {
    if (!isHardcoverRecoverySourceRequest(request)) {
      return Promise.reject(new TypeError("invalid recovery source request"));
    }
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverRecoveryConfirmSource,
      request,
    ) as Promise<HardcoverRecoveryRunState | null>;
  },

  /** One match attempt against the Hardcover catalog; network stays in main. */
  hardcoverMatchBook(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverMatchBook,
      request,
    ) as Promise<HardcoverMatchOutcome>;
  },

  /** Manual catalog search by title and author. */
  hardcoverSearchBooks(
    request: HardcoverSearchRequest,
  ): Promise<{ candidates: HardcoverCandidate[] }> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverSearchBooks, request) as Promise<{
      candidates: HardcoverCandidate[];
    }>;
  },

  /** Accept one picked Hardcover book: link it and cache its facts. */
  hardcoverAcceptMatch(request: HardcoverAcceptRequest): Promise<Record<string, never>> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverAcceptMatch, request) as Promise<
      Record<string, never>
    >;
  },

  /** Resolve a pasted Hardcover URL and accept the book it names. */
  hardcoverPasteLink(request: HardcoverPasteRequest): Promise<Record<string, never>> {
    return ipcRenderer.invoke(IPC_CHANNELS.hardcoverPasteLink, request) as Promise<
      Record<string, never>
    >;
  },

  /** The reader's own Hardcover library entry for one book, or null. */
  hardcoverReadUserBook(request: HardcoverUserBookRequest): Promise<HardcoverUserBook | null> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverReadUserBook,
      request,
    ) as Promise<HardcoverUserBook | null>;
  },

  /** Write the reader's half-star rating; null clears it. */
  hardcoverSetRating(request: HardcoverRatingRequest): Promise<HardcoverUserBook> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverSetRating,
      request,
    ) as Promise<HardcoverUserBook>;
  },

  /** Write the status the reader picked in the Overview; remote-only. */
  hardcoverSetStatus(request: HardcoverStatusRequest): Promise<HardcoverUserBook> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverSetStatus,
      request,
    ) as Promise<HardcoverUserBook>;
  },

  /** Read the matched book's comparison values; the catalog call stays in main. */
  hardcoverReadComparison(request: HardcoverComparisonRequest): Promise<HardcoverComparison> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverReadComparison,
      request,
    ) as Promise<HardcoverComparison>;
  },

  /** Apply picked comparison values over library overrides; cover bytes stay in main. */
  hardcoverApplyMetadata(request: HardcoverApplyMetadataRequest): Promise<HardcoverBookMetadata> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.hardcoverApplyMetadata,
      request,
    ) as Promise<HardcoverBookMetadata>;
  },

  /**
   * Raw bytes of a stored book's source file, fetched over the scoped
   * `exoshelf://` protocol (range-capable, never base64 through IPC).
   */
  async fetchBookBytes(bookId: number, format: string): Promise<ArrayBuffer> {
    if (!isValidBookId(bookId) || !isValidBookFormat(format)) {
      throw new TypeError(`invalid book request: ${String(bookId)} ${String(format)}`);
    }
    const response = await fetch(`exoshelf://book/${bookId}?format=${format}`);
    if (!response.ok) {
      throw new Error(`failed to load book ${bookId}: ${response.status}`);
    }
    return response.arrayBuffer();
  },

  /** Absolute path of a dropped File (sandbox-safe; File.path is gone). */
  pathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },
};

export type ExoShelfPreloadApi = typeof api;

contextBridge.exposeInMainWorld("exoshelf", api);
