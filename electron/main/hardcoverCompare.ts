import { promises as fs } from "node:fs";

import { HARDCOVER_COMPARE_QUERY, HARDCOVER_PROVIDER } from "./hardcoverConstants";
import {
  authorNames,
  coverUrl,
  firstSeries,
  genreNames,
  imageMediaType,
  numberOrNull,
  type RawBook,
  type RawEdition,
} from "./hardcoverFacts";
import type { HardcoverFetch } from "./hardcoverTypes";
import type { HardcoverMatchState } from "../shared/hardcoverMatch";
import type {
  HardcoverApplyMetadataRequest,
  HardcoverBookMetadata,
  HardcoverComparison,
  HardcoverComparisonFields,
  HardcoverComparisonRequest,
} from "../shared/hardcoverCompare";

/**
 * The comparison/apply engine (slice 4): one catalog read for the dialog's
 * values, and the overrides-only apply that keeps the book file untouched.
 * The cover travels from the cached match artwork as bytes, read in main.
 */

export interface HardcoverCompareDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  fetch: HardcoverFetch;
  readFile?: (path: string) => Promise<Buffer>;
}

const EMPTY_FIELDS: HardcoverComparisonFields = {
  title: null,
  subtitle: null,
  authors: null,
  publisher: null,
  language: null,
  isbn: null,
  publicationDate: null,
  series: null,
  seriesIndex: null,
  description: null,
  subjects: null,
};

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function editionOf(book: RawBook, state: HardcoverMatchState): RawEdition | null {
  const editionId = state.match?.editionId ?? state.match?.facts?.edition?.id ?? null;
  if (editionId === null) return null;
  return (book.editions ?? []).find((edition) => edition.id === editionId) ?? null;
}

function fieldsFor(book: RawBook, edition: RawEdition | null): HardcoverComparisonFields {
  const authors = authorNames(book);
  const subjects = genreNames(book.cached_tags);
  const series = firstSeries(book);
  const language = edition?.language?.code2 ?? edition?.language?.language ?? null;
  const year = numberOrNull(book.release_year);
  const publicationDate =
    text(edition?.release_date) ?? text(book.release_date) ?? (year === null ? null : String(year));
  return {
    title: text(book.title),
    subtitle: text(book.subtitle),
    authors: authors.length === 0 ? null : authors,
    publisher: text(edition?.publisher?.name),
    language: text(language),
    isbn: text(edition?.isbn_13) ?? text(edition?.isbn_10),
    publicationDate,
    series: series === null ? null : text(series.name),
    seriesIndex: series === null ? null : numberOrNull(series.position),
    description: text(book.description),
    subjects: subjects.length === 0 ? null : subjects,
  };
}

export class HardcoverCompare {
  private readonly deps: HardcoverCompareDeps;
  private readonly readFile: (path: string) => Promise<Buffer>;
  private readonly comparisonCovers = new Map<string, string>();

  constructor(deps: HardcoverCompareDeps) {
    this.deps = deps;
    this.readFile = deps.readFile ?? ((path) => fs.readFile(path));
  }

  async readComparison(request: HardcoverComparisonRequest): Promise<HardcoverComparison> {
    const data = await this.deps.graphql<{ books?: RawBook[] | null }>(HARDCOVER_COMPARE_QUERY, {
      id: request.hardcoverBookId,
    });
    const state = await this.matchState(request.bookUid);
    const book = Array.isArray(data.books) ? data.books[0] : undefined;
    const coverPath = await this.coverPathFor(
      request.bookUid,
      state.match?.coverPath ?? null,
      book,
    );
    return {
      hardcoverBookId: request.hardcoverBookId,
      coverPath,
      fields: book === undefined ? { ...EMPTY_FIELDS } : fieldsFor(book, editionOf(book, state)),
    };
  }

  async applyMetadata(request: HardcoverApplyMetadataRequest): Promise<HardcoverBookMetadata> {
    let coverBytes: string | null = null;
    if (request.applyCover) {
      const state = await this.matchState(request.bookUid);
      const coverPath =
        state.match?.coverPath ?? this.comparisonCovers.get(request.bookUid) ?? null;
      if (coverPath === null) throw new Error("The Hardcover cover is not available.");
      try {
        coverBytes = (await this.readFile(coverPath)).toString("base64");
      } catch {
        throw new Error("The Hardcover cover could not be read.");
      }
    }
    await this.deps.sidecar.call("apply_book_metadata", {
      bookId: request.bookId,
      form: request.form,
    });
    if (coverBytes !== null) {
      await this.deps.sidecar.call("set_book_cover_bytes", {
        bookId: request.bookId,
        bytes: coverBytes,
      });
    }
    return (await this.deps.sidecar.call("get_book_metadata", {
      bookId: request.bookId,
    })) as HardcoverBookMetadata;
  }

  /** Use the cached match artwork, or fetch the catalog cover once for the dialog. */
  private async coverPathFor(
    bookUid: string,
    cachedPath: string | null,
    book: RawBook | undefined,
  ): Promise<string | null> {
    if (cachedPath !== null) return cachedPath;
    const remembered = this.comparisonCovers.get(bookUid);
    if (remembered !== undefined) return remembered;
    if (book === undefined) return null;
    const url = coverUrl(book);
    if (url === null) return null;
    try {
      const response = await this.deps.fetch(url);
      if (!response.ok) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) return null;
      const mediaType = imageMediaType(buffer, response.headers.get("content-type"));
      if (mediaType === null) return null;
      const reply = (await this.deps.sidecar.call("cache_provider_cover", {
        bytes: buffer.toString("base64"),
        mediaType,
      })) as { path?: unknown } | null;
      const path = typeof reply?.path === "string" ? reply.path : null;
      if (path !== null) this.comparisonCovers.set(bookUid, path);
      return path;
    } catch {
      return null;
    }
  }

  private async matchState(bookUid: string): Promise<HardcoverMatchState> {
    const state = (await this.deps.sidecar.call("get_provider_match_state", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as Partial<HardcoverMatchState> | null;
    return {
      match: state?.match ?? null,
      missCheckedAt: state?.missCheckedAt ?? null,
      userBook: state?.userBook ?? null,
    };
  }
}
