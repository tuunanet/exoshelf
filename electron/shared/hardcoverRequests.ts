/**
 * Request shapes the renderer sends to the matching channels (slice 2). The
 * payload shapes live in `electron/shared/hardcoverMatch.ts`; these are only
 * the arguments, shared so preload, main, and the bridge describe them
 * identically.
 */

export interface HardcoverMatchRequest {
  bookUid: string;
  isbn: string | null;
  title: string;
  author: string | null;
}

export interface HardcoverSearchRequest {
  title: string;
  author: string;
}

export interface HardcoverAcceptRequest {
  bookUid: string;
  hardcoverBookId: number;
}

export interface HardcoverPasteRequest {
  bookUid: string;
  url: string;
}

export interface HardcoverUserBookRequest {
  bookUid: string;
  hardcoverBookId: number;
}

export interface HardcoverRatingRequest {
  bookUid: string;
  rating: number | null; // null clears
}

/** The five statuses the picker offers, as the canonical stored slugs. */
export type HardcoverStatusValue = "want_to_read" | "reading" | "read" | "paused" | "dropped";

export interface HardcoverStatusRequest {
  bookUid: string;
  status: HardcoverStatusValue;
}
