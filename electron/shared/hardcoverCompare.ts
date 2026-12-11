/**
 * Shared types for "Update from Hardcover" (slice 4). The adapter's comparison
 * shape, the request arguments the renderer sends over the Path-B channels,
 * and the metadata view the sidecar returns after applying.
 */

/** One comparison field: the value Hardcover offers, or null when unavailable. */
export interface HardcoverComparisonFields {
  title: string | null;
  subtitle: string | null;
  authors: string[] | null;
  publisher: string | null;
  language: string | null;
  isbn: string | null;
  publicationDate: string | null;
  series: string | null;
  seriesIndex: number | null;
  description: string | null;
  subjects: string[] | null;
}

/** Everything the comparison dialog needs for one matched book. */
export interface HardcoverComparison {
  hardcoverBookId: number;
  coverPath: string | null;
  fields: HardcoverComparisonFields;
}

/** The metadata form the renderer applies over its current draft. */
export interface HardcoverMetadataForm {
  title: string;
  subtitle: string | null;
  publisher: string | null;
  language: string | null;
  isbn: string | null;
  description: string | null;
  publicationDate: string | null;
  series: string | null;
  seriesIndex: number | null;
  authors: string[];
  subjects: string[];
}

/** Which fields differ from the source file, matching the sidecar view. */
export interface HardcoverMetadataOverridden {
  title: boolean;
  subtitle: boolean;
  publisher: boolean;
  language: boolean;
  isbn: boolean;
  description: boolean;
  publicationDate: boolean;
  series: boolean;
  cover: boolean;
  authors: boolean;
  subjects: boolean;
}

/** The refreshed curation view the sidecar returns after an apply. */
export interface HardcoverBookMetadata {
  bookId: number;
  effective: HardcoverMetadataForm;
  source: HardcoverMetadataForm;
  overridden: HardcoverMetadataOverridden;
  coverPath: string | null;
  sourceCoverPath: string | null;
}

export interface HardcoverComparisonRequest {
  bookUid: string;
  hardcoverBookId: number;
}

export interface HardcoverApplyMetadataRequest {
  bookId: number;
  bookUid: string;
  form: HardcoverMetadataForm;
  applyCover: boolean;
}
