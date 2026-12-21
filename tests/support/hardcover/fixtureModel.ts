export type HardcoverFixtureStatus = "want_to_read" | "reading" | "read" | "paused" | "dropped";

export interface HardcoverFixtureEdition {
  id: number;
  format?: string | null;
  readingFormatId?: number | null;
  audioSeconds?: number | null;
  pages?: number | null;
  releaseYear?: number | null;
  releaseDate?: string | null;
  isbn10?: string | null;
  isbn13?: string | null;
  subtitle?: string | null;
  language?: string | { code2?: string; language?: string } | null;
  publisher?: string | null;
  usersReadCount?: number | null;
}

export interface HardcoverFixtureBook {
  id: number;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  slug?: string | null;
  releaseYear?: number | null;
  releaseDate?: string | null;
  rating?: number | null;
  ratingsCount?: number | null;
  genres?: string[];
  authors?: string[];
  series?: { name: string; position?: number | null } | null;
  cover?: string | null;
  editions?: HardcoverFixtureEdition[];
}

export interface HardcoverFixtureRead {
  id?: number;
  editionId?: number | null;
  progress?: number | null;
  progressPages?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

export interface HardcoverFixtureUserBook {
  id?: number;
  bookId: number;
  editionId?: number | null;
  status?: HardcoverFixtureStatus | string | null;
  statusId?: number | null;
  rating?: number | null;
  reads?: HardcoverFixtureRead[];
}

export interface HardcoverFixtureAccount {
  id: number;
  username: string;
  userBooks?: HardcoverFixtureUserBook[];
}

export interface HardcoverFixtureScenario {
  /** Single-account form; shorthand for one account with id 101. */
  username?: string;
  books?: HardcoverFixtureBook[];
  userBooks?: HardcoverFixtureUserBook[];
  /** Multi-account form for A→B journeys; the first account is active. */
  accounts?: HardcoverFixtureAccount[];
}

export const FIXTURE_STATUS_BY_ID: Record<number, { label: string; slug: HardcoverFixtureStatus }> =
  {
    1: { label: "Want to Read", slug: "want_to_read" },
    2: { label: "Currently Reading", slug: "reading" },
    3: { label: "Read", slug: "read" },
    4: { label: "Paused", slug: "paused" },
    5: { label: "Did Not Finish", slug: "dropped" },
  };

export function statusIdFromSeed(
  status: string | null | undefined,
  explicit?: number | null,
): number | null {
  if (explicit !== undefined && explicit !== null) return explicit;
  if (status === undefined || status === null || status.trim() === "") return null;
  const normalized = status.trim().toLowerCase();
  for (const [id, definition] of Object.entries(FIXTURE_STATUS_BY_ID)) {
    if (normalized === definition.slug || normalized === definition.label.toLowerCase()) {
      return Number(id);
    }
  }
  return null;
}

export interface NormalizedEdition {
  id: number;
  format: string | null;
  readingFormatId: number | null;
  audioSeconds: number | null;
  pages: number | null;
  releaseYear: number | null;
  releaseDate: string | null;
  isbn10: string | null;
  isbn13: string | null;
  subtitle: string | null;
  language: { code2?: string; language?: string } | null;
  publisher: string | null;
  usersReadCount: number;
}

export interface NormalizedBook {
  id: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  slug: string | null;
  releaseYear: number | null;
  releaseDate: string | null;
  rating: number | null;
  ratingsCount: number | null;
  genres: string[];
  authors: string[];
  series: { name: string; position: number | null } | null;
  cover: string | null;
  editions: NormalizedEdition[];
}

export interface NormalizedRead {
  id: number;
  editionId: number | null;
  progress: number | null;
  progressPages: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface NormalizedUserBook {
  id: number;
  bookId: number;
  editionId: number | null;
  statusId: number | null;
  rating: number | null;
  reads: NormalizedRead[];
}

export interface HardcoverFixtureSnapshot {
  userBooks: NormalizedUserBook[];
}

export function normalizeEdition(edition: HardcoverFixtureEdition): NormalizedEdition {
  const language =
    typeof edition.language === "string"
      ? { code2: edition.language, language: edition.language }
      : (edition.language ?? null);
  return {
    id: edition.id,
    format: edition.format ?? null,
    readingFormatId: edition.readingFormatId ?? null,
    audioSeconds: edition.audioSeconds ?? null,
    pages: edition.pages ?? null,
    releaseYear: edition.releaseYear ?? null,
    releaseDate: edition.releaseDate ?? null,
    isbn10: edition.isbn10 ?? null,
    isbn13: edition.isbn13 ?? null,
    subtitle: edition.subtitle ?? null,
    language,
    publisher: edition.publisher ?? null,
    usersReadCount: edition.usersReadCount ?? 0,
  };
}

export function normalizeBook(book: HardcoverFixtureBook): NormalizedBook {
  return {
    id: book.id,
    title: book.title,
    subtitle: book.subtitle ?? null,
    description: book.description ?? null,
    slug: book.slug ?? null,
    releaseYear: book.releaseYear ?? null,
    releaseDate: book.releaseDate ?? null,
    rating: book.rating ?? null,
    ratingsCount: book.ratingsCount ?? null,
    genres: book.genres ?? [],
    authors: book.authors ?? [],
    series: book.series ? { name: book.series.name, position: book.series.position ?? null } : null,
    cover: book.cover ?? null,
    editions: (book.editions ?? []).map(normalizeEdition),
  };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}
