import type { HardcoverEditionFacts, HardcoverFacts } from "../shared/hardcoverMatch";
import { AUDIOBOOK_READING_FORMAT_ID } from "./hardcoverConstants";

/**
 * Reading Hardcover's catalog rows: the GraphQL row shapes, the row-to-facts
 * mapping the section renders from, the link/ISBN inputs the adapter accepts,
 * and the cover fields the download path reads. Pure functions, so the
 * matcher stays about flow (ADR 0025 keeps the network in `hardcoverMatching`).
 */

export interface RawEdition {
  id?: number;
  edition_format?: string | null;
  reading_format_id?: number | null;
  audio_seconds?: number | null;
  pages?: number | null;
  release_year?: number | null;
  isbn_10?: string | null;
  isbn_13?: string | null;
  subtitle?: string | null;
  release_date?: string | null;
  language?: { code2?: string | null; language?: string | null } | null;
  users_read_count?: number;
  publisher?: { name?: string | null } | null;
}

export interface RawBook {
  id?: number;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  release_date?: string | null;
  slug?: string | null;
  release_year?: number | null;
  rating?: number | string | null;
  ratings_count?: number | string | null;
  cached_tags?: unknown;
  image?: { url?: string | null } | null;
  cached_image?: unknown;
  contributions?: Array<{ contribution?: string | null; author?: { name?: string } | null }> | null;
  book_series?: Array<{ position?: number | null; series?: { name?: string } | null }> | null;
  featured_book_series?: { position?: number | null; series?: { name?: string } | null } | null;
  editions?: RawEdition[] | null;
}

export type LinkTarget = { kind: "id"; id: number } | { kind: "slug"; slug: string };

/**
 * `…/id/book/{id}`, `…/id/books/{id}`, `…/book/{id}` and `…/books/{slug}`;
 * everything else is refused before any network call.
 */
export function parseHardcoverLink(raw: unknown): LinkTarget | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "hardcover.app" && host !== "www.hardcover.app") return null;
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const path =
    segments.length === 3 &&
    segments[0] === "id" &&
    (segments[1] === "book" || segments[1] === "books")
      ? segments[2]
      : segments.length === 2 && segments[0] === "book"
        ? segments[1]
        : segments.length === 2 && segments[0] === "books"
          ? segments[1]
          : undefined;
  if (path === undefined) return null;
  const decoded = decodeURIComponent(path);
  if (/^\d{1,10}$/.test(decoded)) {
    const id = Number(decoded);
    return Number.isSafeInteger(id) && id > 0 ? { kind: "id", id } : null;
  }
  if (segments[0] === "book") return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(decoded) || decoded.length > 200) return null;
  return { kind: "slug", slug: decoded };
}

/** Strip hyphens and spaces; exact match only, `_like` is disabled upstream. */
export function cleanIsbn(isbn: string | null): string | null {
  if (typeof isbn !== "string") return null;
  const cleaned = isbn.replace(/[-\s]/g, "");
  return /^[0-9Xx]{10}$|^\d{13}$/.test(cleaned) ? cleaned : null;
}

export function numberId(book: RawBook | undefined): number | null {
  return book !== undefined && Number.isSafeInteger(book.id) && (book.id ?? 0) > 0
    ? (book.id as number)
    : null;
}

/** Reorder a `books` result by the rank its ids arrived in. */
export function orderByIds(books: RawBook[], ids: number[]): RawBook[] {
  const byId = new Map<number, RawBook>();
  for (const book of books) {
    const id = numberId(book);
    if (id !== null) byId.set(id, book);
  }
  return ids.flatMap((id) => {
    const book = byId.get(id);
    return book === undefined ? [] : [book];
  });
}

export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `me` is a list in Hardcover's schema; older answers used an object. */
export function firstMe<T>(data: { me?: T | T[] | null }): T | null {
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  return me ?? null;
}

/** The matched edition skips audiobooks; the switch list never shows them. */
function isAudiobook(edition: RawEdition): boolean {
  const format =
    typeof edition.edition_format === "string" ? edition.edition_format.toLowerCase() : "";
  if (format === "audiobook") return true;
  if (edition.reading_format_id === AUDIOBOOK_READING_FORMAT_ID) return true;
  return typeof edition.audio_seconds === "number" && edition.audio_seconds > 0;
}

function editionFacts(edition: RawEdition): HardcoverEditionFacts {
  return {
    id: typeof edition.id === "number" ? edition.id : 0,
    format: typeof edition.edition_format === "string" ? edition.edition_format : null,
    pages: numberOrNull(edition.pages),
    publisher: typeof edition.publisher?.name === "string" ? edition.publisher.name : null,
    isbn13: typeof edition.isbn_13 === "string" ? edition.isbn_13 : null,
    isbn10: typeof edition.isbn_10 === "string" ? edition.isbn_10 : null,
    releaseYear: numberOrNull(edition.release_year),
  };
}

export function authorNames(book: RawBook): string[] {
  const names: string[] = [];
  for (const contribution of book.contributions ?? []) {
    const role = contribution?.contribution;
    if (typeof role === "string" && role.trim().toLowerCase() !== "author") continue;
    const name = contribution?.author?.name;
    if (typeof name !== "string" || name.trim() === "") continue;
    if (!names.includes(name.trim())) names.push(name.trim());
  }
  return names;
}

/** `cached_tags` is jsonb: read the Genre key, whatever shape it carries. */
export function genreNames(cachedTags: unknown): string[] {
  if (cachedTags === null || typeof cachedTags !== "object") return [];
  const genre = (cachedTags as Record<string, unknown>).Genre;
  const entries = Array.isArray(genre)
    ? genre
    : genre === undefined || genre === null
      ? []
      : [genre];
  const names: string[] = [];
  for (const entry of entries) {
    const name =
      typeof entry === "string"
        ? entry
        : entry !== null && typeof entry === "object"
          ? firstStringField(entry as Record<string, unknown>, ["tag", "name", "genre", "value"])
          : null;
    if (typeof name === "string" && name.trim() !== "" && !names.includes(name.trim())) {
      names.push(name.trim());
    }
  }
  return names;
}

function firstStringField(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function positionText(position: number | null | undefined): string | null {
  return typeof position === "number" && Number.isFinite(position) ? String(position) : null;
}

export function firstSeries(book: RawBook): { name: string; position: string | null } | null {
  const featured = book.featured_book_series;
  const featuredName = featured?.series?.name;
  if (typeof featuredName === "string" && featuredName.trim() !== "") {
    return { name: featuredName.trim(), position: positionText(featured?.position) };
  }
  for (const entry of book.book_series ?? []) {
    const name = entry?.series?.name;
    if (typeof name === "string" && name.trim() !== "") {
      return { name: name.trim(), position: positionText(entry?.position) };
    }
  }
  return null;
}

/** Most-read edition wins; audiobooks are filtered out of the facts. */
export function buildFacts(book: RawBook, bookId: number): HardcoverFacts {
  const editions = (book.editions ?? [])
    .slice()
    .sort((a, b) => (b.users_read_count ?? -1) - (a.users_read_count ?? -1));
  const readable = editions.filter((edition) => !isAudiobook(edition));
  const matched = readable[0] ?? editions[0];
  return {
    hardcoverBookId: bookId,
    slug: typeof book.slug === "string" ? book.slug : null,
    title: typeof book.title === "string" ? book.title : "",
    authors: authorNames(book),
    year: numberOrNull(book.release_year),
    series: firstSeries(book),
    genres: genreNames(book.cached_tags),
    rating: numberOrNull(book.rating),
    ratingsCount: numberOrNull(book.ratings_count),
    edition: matched === undefined ? null : editionFacts(matched),
    editions: readable.map(editionFacts),
  };
}

/** The first author name, for suggestion cards. */
export function primaryAuthor(book: RawBook): string | null {
  return authorNames(book)[0] ?? null;
}

export function coverUrl(book: RawBook): string | null {
  const direct = book.image?.url;
  if (typeof direct === "string" && direct.trim() !== "") return direct.trim();
  const cached = book.cached_image;
  if (typeof cached === "string" && cached.trim() !== "") return cached.trim();
  if (cached !== null && typeof cached === "object") {
    const url = firstStringField(cached as Record<string, unknown>, ["url"]);
    if (typeof url === "string" && url.trim() !== "") return url.trim();
  }
  return null;
}

/** Fixed table: the sidecar's artwork cache only stores these four formats. */
export function imageMediaType(buffer: Buffer, contentType: string | null): string | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("ascii") === "GIF8") return "image/gif";
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  const normalized = type === "image/jpg" ? "image/jpeg" : type;
  if (normalized === undefined) return null;
  return ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(normalized)
    ? normalized
    : null;
}
