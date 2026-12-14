/**
 * Shared types for the Hardcover matching surface (slice 2).
 *
 * Single source of truth: the electron adapter serializes these shapes from
 * `electron/main/hardcoverMatching.ts` and the sidecar RPC returns them with
 * camelCase fields. Main, preload, and the renderer all import from here.
 */

/** One Hardcover edition as cached beside the match. */
export interface HardcoverEditionFacts {
  id: number;
  /** `edition_format` — hardcover, paperback, ebook, audiobook, … */
  format: string | null;
  pages: number | null;
  publisher: string | null;
  isbn13: string | null;
  isbn10: string | null;
  releaseYear: number | null;
}

/** The catalog facts shown in the Hardcover section, cached locally. */
export interface HardcoverFacts {
  hardcoverBookId: number;
  slug: string | null;
  title: string;
  authors: string[];
  year: number | null;
  series: { name: string; position: string | null } | null;
  genres: string[];
  /** Community rating, labelled as Hardcover's in the UI. */
  rating: number | null;
  ratingsCount: number | null;
  /** The matched edition. */
  edition: HardcoverEditionFacts | null;
  /** Switch-editions list; audiobooks are excluded by the adapter. */
  editions: HardcoverEditionFacts[];
}

/** The reader's own Hardcover library entry for the matched book. */
export interface HardcoverUserBook {
  /** Reader's star rating, 0–5 in halves; null when unrated. */
  rating: number | null;
  /** Hardcover status slug/name; null when the book is not in the library. */
  status: string | null;
  /** Library entry id; needed to write reads. Absent on rating-only writes. */
  userBookId?: number | null;
  /** Latest read's raw progress value; `progressPages` is preferred. */
  progress?: number | null;
  /** Latest read's page position on its edition. */
  progressPages?: number | null;
  /** Edition the latest read is attached to. */
  editionId?: number | null;
  /**
   * The reader removed the book from their Hardcover shelf on site. While
   * true, automatic pushes hold the position and never insert the book again.
   */
  removedOnSite?: boolean;
}

/** Cached match state for one book, as returned by `get_provider_match_state`. */
export interface HardcoverMatchState {
  match: {
    editionId: number | null;
    facts: HardcoverFacts;
    coverPath: string | null;
  } | null;
  /** RFC3339 timestamp of the last "nothing found" attempt, or null. */
  missCheckedAt: string | null;
  userBook: HardcoverUserBook | null;
}

/** One unaccepted search/suggestion result. Never a link. */
export interface HardcoverCandidate {
  hardcoverBookId: number;
  title: string;
  author: string | null;
  year: number | null;
  coverPath: string | null;
}

/** Result of an automatic match attempt. */
export type HardcoverMatchOutcome =
  | { outcome: "linked" }
  | { outcome: "suggestions"; candidates: HardcoverCandidate[] }
  | { outcome: "not-found" };
