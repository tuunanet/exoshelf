/**
 * The renderer's only window.exoshelf consumer (docs/ARCHITECTURE.md); every
 * sidecar call, picker, and protocol URL goes through these typed wrappers.
 */

import type {
  Annotation,
  AnnotationInput,
  AnnotationPatch,
  Book,
  BookFile,
  BookFormat,
  BookMetadata,
  BookTrashEntry,
  BulkForgetOutcome,
  CollectionSummary,
  EditionBook,
  EditionLinkOutcome,
  ForgetOutcome,
  ImportReport,
  IndexingRetry,
  LibraryChange,
  LibraryStats,
  LocateOutcome,
  MetadataFields,
  ReadingHistoryBook,
  ReadingProgressInput,
  ReadingProgressRecord,
  RestoreMode,
  RestoreOutcome,
  SearchHit,
} from "@/types/domain";
import { MAX_BULK_BOOK_IDS, type StorageRootId } from "../../../electron/shared/pathSchema";
import type { StorageReport } from "../../../electron/shared/storageReport";
import type {
  HardcoverAcceptRequest,
  HardcoverMatchOutcome,
  HardcoverMatchRequest,
  HardcoverMatchState,
  HardcoverPasteRequest,
  HardcoverSearchRequest,
  HardcoverUserBookRequest,
} from "./bridgeTypes";

import type {
  SyncConnectOptions,
  SyncConnectResult,
  SyncDiagnostics,
  SyncIssue,
  SyncStatus,
  SyncTrashEntry,
  ExoShelfApi,
  HardcoverStatus,
  UnwatchProgress,
  WaitingBook,
} from "./bridgeTypes";
export type * from "./bridgeTypes";

export function exoshelf(): ExoShelfApi {
  if (!window.exoshelf) {
    throw new Error("exoshelf preload bridge is unavailable outside the Electron app");
  }
  return window.exoshelf;
}

async function invoke<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  return exoshelf().invoke(method, params) as Promise<T>;
}

function onEvent<T>(name: string, callback: (payload: T) => void): () => void {
  return exoshelf().onEvent(name, callback as (payload: unknown) => void);
}

export function getLibraryStats(): Promise<LibraryStats> {
  return invoke("get_library_stats");
}

export function listBooks(): Promise<Book[]> {
  return invoke("list_books");
}

export function listReadingHistory(query?: string): Promise<ReadingHistoryBook[]> {
  const params = query === undefined || query.trim() === "" ? {} : { query };
  return invoke("list_reading_history", params);
}

export function searchLibrary(query: string): Promise<SearchHit[]> {
  return invoke("search_books", { query });
}

export function scanLibrary(path: string): Promise<ImportReport> {
  return invoke("scan_library", { path });
}

export function importPaths(paths: string[]): Promise<ImportReport> {
  return invoke("import_paths", { paths });
}

export function unwatchLocations(paths: string[]): Promise<number> {
  return invoke("unwatch_locations", { paths });
}

export function onWatchedFoldersChanged(callback: () => void): Promise<() => void> {
  return Promise.resolve(onEvent<null>("watched-folders-changed", () => callback()));
}

export function onUnwatchProgress(
  callback: (progress: UnwatchProgress) => void,
): Promise<() => void> {
  return Promise.resolve(onEvent<UnwatchProgress>("unwatch-progress", callback));
}

export function onImportProgress(
  callback: (batch: { books: Book[] }) => void,
): Promise<() => void> {
  return Promise.resolve(onEvent<{ books: Book[] }>("import-progress", callback));
}

export function onLibraryChanged(callback: (change: LibraryChange) => void): Promise<() => void> {
  return Promise.resolve(onEvent<LibraryChange>("library-changed", callback));
}

export function removeBook(bookId: number): Promise<boolean> {
  return invoke("remove_book", { bookId });
}

export function listBookFiles(bookId: number): Promise<BookFile[]> {
  return invoke("list_book_files", { bookId });
}

export function listBookEditions(bookId: number): Promise<EditionBook[]> {
  return invoke("list_book_editions", { bookId });
}

export function linkBookEdition(
  sourceBookId: number,
  targetBookId: number,
  copyProgress = true,
): Promise<EditionLinkOutcome> {
  return invoke(
    "link_book_edition",
    copyProgress ? { sourceBookId, targetBookId } : { sourceBookId, targetBookId, copyProgress },
  );
}

export function removeBookFile(bookId: number, fileId: number): Promise<boolean> {
  return invoke("remove_book_file", { bookId, fileId });
}

export function resetBookReadingData(bookId: number): Promise<boolean> {
  return invoke("reset_book_reading_data", { bookId });
}

export function retryIndexing(bookId: number): Promise<IndexingRetry> {
  return invoke("retry_indexing", { bookId });
}

export function forgetBook(bookId: number): Promise<ForgetOutcome> {
  return invoke("forget_book", { bookId });
}

export async function forgetBooks(bookIds: number[]): Promise<BulkForgetOutcome> {
  if (bookIds.length <= MAX_BULK_BOOK_IDS) {
    return invoke("forget_books", { bookIds });
  }
  const outcome: BulkForgetOutcome = { forgotten: 0, trashIds: [] };
  for (let start = 0; start < bookIds.length; start += MAX_BULK_BOOK_IDS) {
    const chunk = bookIds.slice(start, start + MAX_BULK_BOOK_IDS);
    const part = await invoke<BulkForgetOutcome>("forget_books", { bookIds: chunk });
    outcome.forgotten += part.forgotten;
    outcome.trashIds.push(...part.trashIds);
  }
  return outcome;
}

export function listBookTrash(): Promise<BookTrashEntry[]> {
  return invoke("list_book_trash");
}

export function eraseBookTrash(trashId: number): Promise<boolean> {
  return invoke("erase_book_trash", { trashId });
}

export function restoreBook(
  trashId: number,
  mode?: RestoreMode,
  pickedPath?: string,
): Promise<RestoreOutcome> {
  return invoke("restore_book", {
    trashId,
    ...(mode === undefined ? null : { mode }),
    ...(pickedPath === undefined ? null : { pickedPath }),
  });
}

export function getBookMetadata(bookId: number): Promise<BookMetadata | null> {
  return invoke("get_book_metadata", { bookId });
}

export function resetBookMetadata(bookId: number): Promise<BookMetadata> {
  return invoke("reset_book_metadata", { bookId });
}

export function setBookCover(bookId: number, imagePath: string): Promise<Book> {
  return invoke("set_book_cover", { bookId, imagePath });
}

export function clearBookCoverOverride(bookId: number): Promise<Book> {
  return invoke("clear_book_cover_override", { bookId });
}

export function embedBookMetadata(bookId: number, form: MetadataFields): Promise<BookMetadata> {
  return invoke("embed_book_metadata", { bookId, form });
}

export function pickCoverImage(): Promise<string | null> {
  return exoshelf().pickCoverImage();
}

export function reconnectBook(bookId: number, path: string): Promise<Book> {
  return invoke("reconnect_book", { bookId, path });
}

export function locateBookFile(bookId: number, path: string): Promise<LocateOutcome> {
  return invoke("locate_book", { bookId, path });
}

export function relinkBook(bookId: number, path: string): Promise<Book> {
  return invoke("relink_book", { bookId, path });
}

export function getBookBytes(bookId: number, format: BookFormat): Promise<ArrayBuffer> {
  return exoshelf().fetchBookBytes(bookId, format);
}

export function getEpubSession(bookId: number): Promise<{ manifest: unknown; positions: unknown }> {
  return invoke("get_epub_session", { bookId });
}

export function getReadingProgress(bookId: number): Promise<ReadingProgressRecord | null> {
  return invoke("get_reading_progress", { bookId });
}

export function saveReadingProgress(bookId: number, progress: ReadingProgressInput): Promise<null> {
  return invoke("save_reading_progress", { bookId, progress });
}

export function markBookFinished(bookId: number): Promise<null> {
  return invoke("mark_book_finished", { bookId });
}

export function markBookOpened(bookId: number): Promise<null> {
  return invoke("mark_book_opened", { bookId });
}

export function readerOpened(bookId: number): Promise<null> {
  return invoke("reader_opened", { bookId });
}

export function readerClosed(bookId: number): Promise<null> {
  return invoke("reader_closed", { bookId });
}

export function listCollections(): Promise<CollectionSummary[]> {
  return invoke("list_collections");
}

export function createCollection(name: string): Promise<CollectionSummary> {
  return invoke("create_collection", { name });
}

export function renameCollection(collectionId: number, name: string): Promise<CollectionSummary> {
  return invoke("rename_collection", { collectionId, name });
}

export function deleteCollection(collectionId: number): Promise<boolean> {
  return invoke("delete_collection", { collectionId });
}

export function addBookToCollection(bookId: number, collectionId: number): Promise<null> {
  return invoke("add_book_to_collection", { bookId, collectionId });
}

export function removeBookFromCollection(bookId: number, collectionId: number): Promise<boolean> {
  return invoke("remove_book_from_collection", { bookId, collectionId });
}

export function listAnnotations(bookId: number): Promise<Annotation[]> {
  return invoke("list_annotations", { bookId });
}

export function createAnnotation(bookId: number, annotation: AnnotationInput): Promise<Annotation> {
  return invoke("create_annotation", { bookId, annotation });
}

export function updateAnnotation(id: number, patch: AnnotationPatch): Promise<Annotation | null> {
  return invoke("update_annotation", { id, patch });
}

export function deleteAnnotation(id: number): Promise<boolean> {
  return invoke("delete_annotation", { id });
}

export function pickDirectory(): Promise<string | null> {
  return exoshelf().pickDirectory();
}

export function pickSyncFolder(): Promise<string | null> {
  return exoshelf().pickSyncFolder();
}

export function getSyncStatus(): Promise<SyncStatus> {
  return invoke("sync_status");
}

export function getSyncDiagnostics(): Promise<SyncDiagnostics> {
  return invoke("sync_diagnostics");
}

export function connectSync(
  path: string,
  options: SyncConnectOptions = {},
): Promise<SyncConnectResult> {
  return invoke("sync_connect", { path, ...options });
}

export function disconnectSync(): Promise<SyncStatus> {
  return invoke("sync_disconnect");
}

export function syncNow(): Promise<SyncStatus> {
  return invoke("sync_now");
}

export function listWaitingBooks(): Promise<WaitingBook[]> {
  return invoke("list_waiting_books");
}

export function forgetWaitingBook(bookUid: string): Promise<boolean> {
  return invoke("forget_waiting_book", { bookUid });
}

export function forgetAllWaitingBooks(): Promise<number> {
  return invoke("forget_all_waiting_books");
}

export function attachWaitingBook(bookUid: string, path: string): Promise<Book> {
  return invoke("attach_waiting_book", { bookUid, path });
}

export function dismissAllSyncIssues(): Promise<number> {
  return invoke("dismiss_all_sync_issues");
}

export function listSyncIssues(): Promise<SyncIssue[]> {
  return invoke("sync_issues");
}

export function dismissSyncIssue(id: number): Promise<boolean> {
  return invoke("sync_dismiss_issue", { id });
}

export function retrySyncIssue(id: number): Promise<boolean> {
  return invoke("sync_retry_issue", { id });
}

export function listSyncTrash(): Promise<SyncTrashEntry[]> {
  return invoke("sync_trash");
}

export function restoreSyncTrash(id: number): Promise<boolean> {
  return invoke("sync_restore", { id });
}

export function setSyncDeviceName(name: string): Promise<SyncStatus> {
  return invoke("sync_set_device_name", { name });
}

export function setSyncAutoRetry(enabled: boolean): Promise<SyncStatus> {
  return invoke("sync_set_auto_retry", { enabled });
}

export function getHardcoverStatus(): Promise<HardcoverStatus> {
  return exoshelf().hardcoverStatus();
}

export function setHardcoverEnabled(enabled: boolean): Promise<HardcoverStatus> {
  return invoke<HardcoverStatus>("hardcover_set_enabled", { enabled });
}

export function signInHardcover(): Promise<HardcoverStatus> {
  return exoshelf().hardcoverSignIn();
}

export function signOutHardcover(): Promise<HardcoverStatus> {
  return exoshelf().hardcoverSignOut();
}

export function getProviderMatchState(bookUid: string): Promise<HardcoverMatchState> {
  return invoke("get_provider_match_state", { bookUid, provider: "hardcover" });
}
export function setProviderMatchEdition(
  bookUid: string,
  editionId: number,
): Promise<HardcoverMatchState> {
  return invoke("set_provider_match_edition", { bookUid, provider: "hardcover", editionId });
}
export function countBookPages(bookUid: string): Promise<{ pageCount: number } | null> {
  return invoke("count_book_pages", { bookUid });
}
export function unlinkProviderBook(bookUid: string, provider: string): Promise<boolean> {
  return invoke("unlink_provider_book", { bookUid, provider });
}
export function hardcoverMatchBook(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome> {
  return exoshelf().hardcoverMatchBook(request);
}
export function hardcoverSearchBooks(request: HardcoverSearchRequest) {
  return exoshelf().hardcoverSearchBooks(request);
}
export function hardcoverAcceptMatch(request: HardcoverAcceptRequest) {
  return exoshelf().hardcoverAcceptMatch(request);
}
export function hardcoverPasteLink(request: HardcoverPasteRequest): Promise<Record<string, never>> {
  return exoshelf().hardcoverPasteLink(request);
}
export function hardcoverReadUserBook(request: HardcoverUserBookRequest) {
  return exoshelf().hardcoverReadUserBook(request);
}
export function onHardcoverChanged(callback: (payload: { bookUid: string }) => void) {
  return Promise.resolve(onEvent<{ bookUid: string }>("hardcover-changed", callback));
}

export function onSyncStatus(callback: (status: SyncStatus) => void): Promise<() => void> {
  return Promise.resolve(onEvent<SyncStatus>("sync-status", callback));
}

export function onSyncApplied(
  callback: (payload: { bookIds: number[] }) => void,
): Promise<() => void> {
  return Promise.resolve(onEvent<{ bookIds: number[] }>("sync-applied", callback));
}

export function pickBookFile(trashId?: number): Promise<string | null> {
  return exoshelf().pickBookFile(trashId);
}

export function pickBookFiles(): Promise<string[]> {
  return exoshelf().pickBookFiles();
}

export function revealBook(bookId: number): Promise<void> {
  return exoshelf().revealBook(bookId);
}

export function getStorageReport(): Promise<StorageReport> {
  return exoshelf().storageReport();
}

export function openDataFolder(rootId: StorageRootId): Promise<void> {
  return exoshelf().openDataFolder(rootId);
}

export function openLibraryLocation(locationId: number): Promise<void> {
  return exoshelf().openLibraryLocation(locationId);
}

export function openSyncFolder(): Promise<void> {
  return exoshelf().openSyncFolder();
}

export function copyDataPath(rootId: StorageRootId): Promise<void> {
  return exoshelf().copyDataPath(rootId);
}

export function copyLibraryLocationPath(locationId: number): Promise<void> {
  return exoshelf().copyLibraryLocationPath(locationId);
}

export function copyText(text: string): Promise<void> {
  return exoshelf().copyText(text);
}

export function clearCache(): Promise<number> {
  return exoshelf().clearCache();
}

export function pathForFile(file: File): string {
  return exoshelf().pathForFile(file);
}

/**
 * `exoshelf://cover/<name>`: only the cover's file name crosses the protocol
 * boundary, so the stored absolute path never round-trips (issue #84 T-1).
 */
export function coverFileUrl(coverPath: string): string {
  const lastSeparator = Math.max(coverPath.lastIndexOf("/"), coverPath.lastIndexOf("\\"));
  return `exoshelf://cover/${encodeURIComponent(coverPath.slice(lastSeparator + 1))}`;
}
