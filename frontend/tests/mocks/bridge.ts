import { vi, type Mock } from "vite-plus/test";
import { makeHardcoverStatus } from "../factories";

import type {
  HardcoverAcceptRequest,
  HardcoverMatchRequest,
  HardcoverPasteRequest,
  HardcoverRatingRequest,
  HardcoverSearchRequest,
  HardcoverStatusRequest,
  HardcoverUserBookRequest,
} from "../../../electron/shared/hardcoverRequests";
import type {
  HardcoverCandidate,
  HardcoverMatchOutcome,
  HardcoverUserBook,
} from "../../../electron/shared/hardcoverMatch";
import type {
  HardcoverApplyMetadataRequest,
  HardcoverBookMetadata,
  HardcoverComparison,
  HardcoverComparisonRequest,
  HardcoverMetadataForm,
} from "../../../electron/shared/hardcoverCompare";
import type {
  HardcoverRecoveryConsent,
  HardcoverRecoveryRunState,
  HardcoverStatus,
  StorageReport,
  StorageRootId,
} from "@/lib/bridge";
import type {
  HardcoverRecoveryBookRequest,
  HardcoverRecoverySourceRequest,
} from "../../../electron/shared/hardcoverRecoveryRun";
import type {
  HardcoverRebuildApplyRequest,
  HardcoverRebuildApplyResult,
  HardcoverRebuildCancelRequest,
  HardcoverRebuildCancelResult,
  HardcoverRebuildPreview,
  HardcoverRebuildPreviewRequest,
} from "../../../electron/shared/hardcoverRebuild";

/**
 * Fake of the `window.exoshelf` preload bridge (electron/preload). App code
 * reaches the outside world only through `@/lib/bridge`, which reads this
 * object — so tests install the fake and drive it, never the real Electron
 * APIs. Importing this module installs the fake (vitest isolates module
 * state per test file); route calls with `mockInvoke` and fire events with
 * `emitBridgeEvent`.
 */

type EventListener = (payload: unknown) => void;

const listeners = new Map<string, Set<EventListener>>();

export const invokeMock = vi.fn();

export const pickDirectoryMock: Mock<() => Promise<string | null>> = vi.fn(async () => null);
export const pickSyncFolderMock: Mock<() => Promise<string | null>> = vi.fn(async () => null);
export const pickBookFileMock: Mock<(trashId?: number) => Promise<string | null>> = vi.fn(
  async () => null,
);
export const pickBookFilesMock: Mock<() => Promise<string[]>> = vi.fn(async () => []);
export const pickCoverImageMock: Mock<() => Promise<string | null>> = vi.fn(async () => null);
export const revealBookMock: Mock<(bookId: number) => Promise<void>> = vi.fn(async () => {});

export const EMPTY_STORAGE_REPORT: StorageReport = {
  roots: [],
  appDataBytes: 0,
  cacheBytes: 0,
  bookLocations: [],
  bookTotalBytes: 0,
  catalog: { books: 0, authors: 0, collections: 0, annotations: 0, readingProgress: 0 },
};

export const storageReportMock: Mock<() => Promise<StorageReport>> = vi.fn(
  async () => EMPTY_STORAGE_REPORT,
);
export const openDataFolderMock: Mock<(rootId: StorageRootId) => Promise<void>> = vi.fn(
  async () => {},
);
export const openLibraryLocationMock: Mock<(locationId: number) => Promise<void>> = vi.fn(
  async () => {},
);
export const openSyncFolderMock: Mock<() => Promise<void>> = vi.fn(async () => {});
export const copyDataPathMock: Mock<(rootId: StorageRootId) => Promise<void>> = vi.fn(
  async () => {},
);
export const copyLibraryLocationPathMock: Mock<(locationId: number) => Promise<void>> = vi.fn(
  async () => {},
);
export const copyTextMock: Mock<(text: string) => Promise<void>> = vi.fn(async () => {});
export const clearCacheMock: Mock<() => Promise<number>> = vi.fn(async () => 0);
export const hardcoverStatusMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(async () =>
  makeHardcoverStatus(),
);
export const hardcoverSignInMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(async () =>
  makeHardcoverStatus({ enabled: true, signedIn: true, username: "Reader" }),
);
export const hardcoverSignOutMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(async () =>
  makeHardcoverStatus({ enabled: true }),
);
export const hardcoverConfirmAccountMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(async () =>
  makeHardcoverStatus({ enabled: true, signedIn: true, username: "Reader" }),
);
export const hardcoverDeclineAccountMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(async () =>
  makeHardcoverStatus({
    enabled: true,
    signedIn: true,
    username: "Reader",
    writeHold: "legacy_declined",
  }),
);
export const hardcoverRebuildPreviewMock: Mock<
  (request: HardcoverRebuildPreviewRequest) => Promise<HardcoverRebuildPreview>
> = vi.fn(async () => ({}) as HardcoverRebuildPreview);
export const hardcoverRebuildCancelMock: Mock<
  (request: HardcoverRebuildCancelRequest) => Promise<HardcoverRebuildCancelResult>
> = vi.fn(async () => "cancelled");
export const hardcoverRebuildApplyMock: Mock<
  (request: HardcoverRebuildApplyRequest) => Promise<HardcoverRebuildApplyResult>
> = vi.fn(async () => ({
  completed: 0,
  skipped: 0,
  failed: 0,
  outcomes: [],
  retryAvailable: false,
  retryAfterMs: null,
  stopped: null,
}));
export const hardcoverRecoveryConsentMock: Mock<() => Promise<HardcoverRecoveryConsent | null>> =
  vi.fn(async () => null);
export const hardcoverRecoveryConsentGrantMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(
  async () => makeHardcoverStatus(),
);
export const hardcoverRecoveryConsentRevokeMock: Mock<() => Promise<HardcoverStatus>> = vi.fn(
  async () => makeHardcoverStatus(),
);
export const hardcoverRecoveryRunMock: Mock<() => Promise<HardcoverRecoveryRunState | null>> =
  vi.fn(async () => null);
export const hardcoverRecoveryApproveMock: Mock<
  (request: HardcoverRecoveryBookRequest) => Promise<HardcoverRecoveryRunState | null>
> = vi.fn(async () => null);
export const hardcoverRecoveryRetryMock: Mock<
  (request?: HardcoverRecoveryBookRequest) => Promise<HardcoverRecoveryRunState | null>
> = vi.fn(async () => null);
export const hardcoverRecoveryConfirmSourceMock: Mock<
  (request: HardcoverRecoverySourceRequest) => Promise<HardcoverRecoveryRunState | null>
> = vi.fn(async () => null);
export const hardcoverMatchBookMock: Mock<
  (request: HardcoverMatchRequest) => Promise<HardcoverMatchOutcome>
> = vi.fn(async () => ({ outcome: "not-found" }));
export const hardcoverSearchBooksMock: Mock<
  (request: HardcoverSearchRequest) => Promise<{ candidates: HardcoverCandidate[] }>
> = vi.fn(async () => ({ candidates: [] }));
export const hardcoverAcceptMatchMock: Mock<
  (request: HardcoverAcceptRequest) => Promise<Record<string, never>>
> = vi.fn(async () => ({}));
export const hardcoverPasteLinkMock: Mock<
  (request: HardcoverPasteRequest) => Promise<Record<string, never>>
> = vi.fn(async () => ({}));
export const hardcoverReadUserBookMock: Mock<
  (request: HardcoverUserBookRequest) => Promise<HardcoverUserBook | null>
> = vi.fn(async () => null);
export const hardcoverSetRatingMock: Mock<
  (request: HardcoverRatingRequest) => Promise<HardcoverUserBook>
> = vi.fn(async () => ({ rating: null, status: null }));
export const hardcoverSetStatusMock: Mock<
  (request: HardcoverStatusRequest) => Promise<HardcoverUserBook>
> = vi.fn(async () => ({ rating: null, status: null }));

const EMPTY_METADATA_FORM: HardcoverMetadataForm = {
  title: "",
  subtitle: null,
  publisher: null,
  language: null,
  isbn: null,
  description: null,
  publicationDate: null,
  series: null,
  seriesIndex: null,
  authors: [],
  subjects: [],
};

export const hardcoverReadComparisonMock: Mock<
  (request: HardcoverComparisonRequest) => Promise<HardcoverComparison>
> = vi.fn(async () => ({
  hardcoverBookId: 1,
  coverPath: null,
  fields: { ...EMPTY_METADATA_FORM },
}));

export const hardcoverApplyMetadataMock: Mock<
  (request: HardcoverApplyMetadataRequest) => Promise<HardcoverBookMetadata>
> = vi.fn(async (request) => ({
  bookId: request.bookId,
  effective: request.form,
  source: { ...EMPTY_METADATA_FORM },
  overridden: {
    title: false,
    subtitle: false,
    publisher: false,
    language: false,
    isbn: false,
    description: false,
    publicationDate: false,
    series: false,
    cover: false,
    authors: false,
    subjects: false,
  },
  coverPath: null,
  sourceCoverPath: null,
}));
export const fetchBookBytesMock: Mock<(bookId: number, format: string) => Promise<ArrayBuffer>> =
  vi.fn(async () => new ArrayBuffer(16));
export const pathForFileMock: Mock<(file: File) => string> = vi.fn(
  (file: File) => `/dropped/${file.name}`,
);

/** Re-install the fake (clears event listeners; invoke routing is per-test). */
export function installExoShelfMock(): void {
  listeners.clear();
  window.exoshelf = {
    invoke: (method, params) =>
      params === undefined ? invokeMock(method) : invokeMock(method, params),
    onEvent: (name, callback) => {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(callback);
      return () => {
        set?.delete(callback);
      };
    },
    pickDirectory: () => pickDirectoryMock(),
    pickSyncFolder: () => pickSyncFolderMock(),
    pickBookFile: (trashId?: number) =>
      trashId === undefined ? pickBookFileMock() : pickBookFileMock(trashId),
    pickBookFiles: () => pickBookFilesMock(),
    pickCoverImage: () => pickCoverImageMock(),
    revealBook: (bookId: number) => revealBookMock(bookId),
    storageReport: () => storageReportMock(),
    openDataFolder: (rootId: StorageRootId) => openDataFolderMock(rootId),
    openLibraryLocation: (locationId: number) => openLibraryLocationMock(locationId),
    openSyncFolder: () => openSyncFolderMock(),
    copyDataPath: (rootId: StorageRootId) => copyDataPathMock(rootId),
    copyLibraryLocationPath: (locationId: number) => copyLibraryLocationPathMock(locationId),
    copyText: (text: string) => copyTextMock(text),
    clearCache: () => clearCacheMock(),
    hardcoverStatus: () => hardcoverStatusMock(),
    hardcoverSignIn: () => hardcoverSignInMock(),
    hardcoverSignOut: () => hardcoverSignOutMock(),
    hardcoverConfirmAccount: () => hardcoverConfirmAccountMock(),
    hardcoverDeclineAccount: () => hardcoverDeclineAccountMock(),
    hardcoverRebuildPreview: (request: HardcoverRebuildPreviewRequest) =>
      hardcoverRebuildPreviewMock(request),
    hardcoverRebuildCancel: (request: HardcoverRebuildCancelRequest) =>
      hardcoverRebuildCancelMock(request),
    hardcoverRebuildApply: (request: HardcoverRebuildApplyRequest) =>
      hardcoverRebuildApplyMock(request),
    hardcoverRecoveryConsent: () => hardcoverRecoveryConsentMock(),
    hardcoverRecoveryConsentGrant: () => hardcoverRecoveryConsentGrantMock(),
    hardcoverRecoveryConsentRevoke: () => hardcoverRecoveryConsentRevokeMock(),
    hardcoverRecoveryRun: () => hardcoverRecoveryRunMock(),
    hardcoverRecoveryApprove: (request: HardcoverRecoveryBookRequest) =>
      hardcoverRecoveryApproveMock(request),
    hardcoverRecoveryRetry: (request?: HardcoverRecoveryBookRequest) =>
      hardcoverRecoveryRetryMock(request),
    hardcoverRecoveryConfirmSource: (request: HardcoverRecoverySourceRequest) =>
      hardcoverRecoveryConfirmSourceMock(request),
    hardcoverMatchBook: (request: HardcoverMatchRequest) => hardcoverMatchBookMock(request),
    hardcoverSearchBooks: (request: HardcoverSearchRequest) => hardcoverSearchBooksMock(request),
    hardcoverAcceptMatch: (request: HardcoverAcceptRequest) => hardcoverAcceptMatchMock(request),
    hardcoverPasteLink: (request: HardcoverPasteRequest) => hardcoverPasteLinkMock(request),
    hardcoverReadUserBook: (request: HardcoverUserBookRequest) =>
      hardcoverReadUserBookMock(request),
    hardcoverSetRating: (request: HardcoverRatingRequest) => hardcoverSetRatingMock(request),
    hardcoverSetStatus: (request: HardcoverStatusRequest) => hardcoverSetStatusMock(request),
    hardcoverReadComparison: (request: HardcoverComparisonRequest) =>
      hardcoverReadComparisonMock(request),
    hardcoverApplyMetadata: (request: HardcoverApplyMetadataRequest) =>
      hardcoverApplyMetadataMock(request),
    fetchBookBytes: (bookId: number, format: string) => fetchBookBytesMock(bookId, format),
    pathForFile: (file: File) => pathForFileMock(file),
  };
}

installExoShelfMock();

/**
 * Route mocked `invoke` calls by method name. Passing an `Error` makes it
 * reject. Book detail always reads its file locations; tests that do not
 * exercise duplicates get an empty list rather than an unexpected-invoke
 * rejection.
 */
export function mockInvoke(responses: Record<string, unknown | Promise<unknown>>): void {
  invokeMock.mockImplementation((method: string) => {
    const response =
      method in responses
        ? responses[method]
        : method === "list_book_files" ||
            method === "list_book_editions" ||
            method === "list_waiting_books"
          ? []
          : undefined;
    if (response === undefined) {
      return Promise.reject(new Error(`unexpected invoke(${method}) in test`));
    }
    if (response instanceof Error) {
      return Promise.reject(response);
    }
    return Promise.resolve(response);
  });
}

/** Simulate a backend event (e.g. `import-progress`) reaching the app. */
export function emitBridgeEvent(name: string, payload: unknown): void {
  for (const callback of listeners.get(name) ?? []) {
    callback(payload);
  }
}

/**
 * Covers are addressed through the scoped `exoshelf://cover/<name>` protocol,
 * where `<name>` is the flat file name of the cached cover; tests assert on
 * this exact URL shape.
 */
export function coverUrlFor(path: string): string {
  const lastSeparator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return `exoshelf://cover/${encodeURIComponent(path.slice(lastSeparator + 1))}`;
}
