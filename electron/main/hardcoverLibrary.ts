import {
  HARDCOVER_PROVIDER,
  INSERT_RATED_USER_BOOK_MUTATION,
  INSERT_STATUS_USER_BOOK_MUTATION,
  READER_USER_BOOK_QUERY,
  STATUS_ID_BY_SLUG,
  STATUS_LABEL_BY_ID,
  UPDATE_USER_BOOK_RATING_MUTATION,
  UPDATE_USER_BOOK_STATUS_MUTATION,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import { firstMe, numberOrNull } from "./hardcoverFacts";
import { mutationError } from "./hardcoverProgressRows";
import type { HardcoverFacts, HardcoverUserBook } from "../shared/hardcoverMatch";
import type { HardcoverRatingRequest, HardcoverStatusRequest } from "../shared/hardcoverRequests";

interface StoredMatch {
  editionId: number | null;
  facts: HardcoverFacts;
}

export interface HardcoverLibraryDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  /** The stored match for one book, so writes can refuse unlinked books. */
  matchState(bookUid: string): Promise<{ match: StoredMatch | null }>;
}

interface ReaderUserBookRow {
  id?: number | string | null;
  edition_id?: number | string | null;
  rating?: number | string | null;
  user_book_status?: { status?: string | null; slug?: string | null } | null;
  user_book_reads?: ReaderReadRow[] | null;
}

interface ReaderReadRow {
  progress?: number | string | null;
  progress_pages?: number | string | null;
  edition_id?: number | string | null;
}

interface ReaderMe {
  user_books?: ReaderUserBookRow[] | null;
}

interface HardcoverLibraryEntry {
  id: number | null;
  userBook: HardcoverUserBook;
}

/**
 * The reader's own library writes: ratings today, statuses with the picker.
 * A write inserts the entry when the book is on no shelf and updates it in
 * place otherwise, then refreshes the cached entry on the provider link.
 */
export class HardcoverLibrary {
  private readonly deps: HardcoverLibraryDeps;

  constructor(deps: HardcoverLibraryDeps) {
    this.deps = deps;
  }

  /**
   * Write the reader's rating to Hardcover: update the library entry, insert
   * one when the book is missing, or clear the rating.
   */
  async setRating(request: HardcoverRatingRequest): Promise<HardcoverUserBook> {
    const state = await this.deps.matchState(request.bookUid);
    const match = state.match;
    if (match === null) throw new Error("This book is not matched to Hardcover.");
    const bookId = match.facts.hardcoverBookId;
    const entry = await this.readEntry(bookId);
    let userBook: HardcoverUserBook;
    if (entry === null) {
      userBook =
        request.rating === null
          ? { rating: null, status: null }
          : await this.insertRated(match, bookId, request.rating);
    } else {
      userBook = await this.updateRated(entry, request.rating);
    }
    await this.writeUserBook(request.bookUid, userBook);
    return userBook;
  }

  /**
   * Write a status the reader picked deliberately: insert the entry when the
   * book is on no shelf, update it in place otherwise, and refresh the cache.
   * Nothing here touches local progress or the read rows; that is the
   * progress sync's business (ADR 0026).
   */
  async setStatus(request: HardcoverStatusRequest): Promise<HardcoverUserBook> {
    const state = await this.deps.matchState(request.bookUid);
    const match = state.match;
    if (match === null) throw new Error("This book is not matched to Hardcover.");
    const statusId = STATUS_ID_BY_SLUG[request.status];
    if (statusId === undefined)
      throw new Error(`Hardcover does not know the status ${request.status}.`);
    const bookId = match.facts.hardcoverBookId;
    const matchEditionId = match.editionId ?? match.facts.edition?.id ?? null;
    const entry = await this.readEntry(bookId);
    const userBook =
      entry === null
        ? await this.insertStatus(bookId, matchEditionId, statusId, request.status)
        : await this.updateStatus(entry, matchEditionId, statusId, request.status);
    await this.writeUserBook(request.bookUid, userBook);
    return userBook;
  }

  /** The reader's library row, or null when the book is not in their library. */
  async readEntry(bookId: number): Promise<HardcoverLibraryEntry | null> {
    const data = await this.deps.graphql<{ me?: ReaderMe | ReaderMe[] | null }>(
      READER_USER_BOOK_QUERY,
      { bookId },
    );
    const me = firstMe(data);
    const row = me?.user_books?.[0];
    if (row === undefined) return null;
    const read = row.user_book_reads?.[0] ?? null;
    return {
      id: numberOrNull(row.id),
      userBook: {
        rating: numberOrNull(row.rating),
        status: libraryStatus(row),
        userBookId: numberOrNull(row.id),
        progress: numberOrNull(read?.progress),
        progressPages: numberOrNull(read?.progress_pages),
        editionId: numberOrNull(read?.edition_id) ?? numberOrNull(row.edition_id),
      },
    };
  }

  async writeUserBook(bookUid: string, userBook: HardcoverUserBook | null): Promise<void> {
    const params: Record<string, unknown> = {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      rating: userBook?.rating ?? null,
      status: userBook?.status ?? null,
    };
    if (userBook === null) {
      params.userBookId = null;
      params.progress = null;
      params.progressPages = null;
      params.editionId = null;
    } else {
      if (userBook.userBookId !== undefined) params.userBookId = userBook.userBookId;
      if (userBook.progress !== undefined) params.progress = userBook.progress;
      if (userBook.progressPages !== undefined) params.progressPages = userBook.progressPages;
      if (userBook.editionId !== undefined) params.editionId = userBook.editionId;
    }
    await this.deps.sidecar.call("set_provider_match_user_book", params);
  }

  private async insertRated(
    match: StoredMatch,
    bookId: number,
    rating: number,
  ): Promise<HardcoverUserBook> {
    const editionId = match.editionId ?? match.facts.edition?.id ?? null;
    const object: Record<string, unknown> = {
      book_id: bookId,
      status_id: WANT_TO_READ_STATUS_ID,
      rating,
    };
    if (editionId !== null) object.edition_id = editionId;
    const data = await this.deps.graphql<Record<string, unknown>>(INSERT_RATED_USER_BOOK_MUTATION, {
      object,
    });
    return payloadUserBook(mutationPayload(data, "insert_user_book"));
  }

  private async updateRated(
    entry: HardcoverLibraryEntry,
    rating: number | null,
  ): Promise<HardcoverUserBook> {
    if (entry.id === null) {
      throw new Error("Hardcover did not return the library entry id for this book.");
    }
    const data = await this.deps.graphql<Record<string, unknown>>(
      UPDATE_USER_BOOK_RATING_MUTATION,
      {
        id: entry.id,
        object: { rating },
      },
    );
    return payloadUserBook(mutationPayload(data, "update_user_book"));
  }

  private async insertStatus(
    bookId: number,
    editionId: number | null,
    statusId: number,
    slug: string,
  ): Promise<HardcoverUserBook> {
    const object: Record<string, unknown> = { book_id: bookId, status_id: statusId };
    if (editionId !== null) object.edition_id = editionId;
    const data = await this.deps.graphql<Record<string, unknown>>(
      INSERT_STATUS_USER_BOOK_MUTATION,
      { object },
    );
    const payload = (data as { insert_user_book?: { id?: unknown } | null }).insert_user_book;
    if (mutationError(payload) !== null) {
      throw new Error(`Hardcover could not save your status: ${mutationError(payload)}`);
    }
    const id = numberOrNull(payload?.id);
    if (id === null) throw new Error("Hardcover did not return the library entry id.");
    return { rating: null, status: STATUS_LABEL_BY_ID[statusId] ?? slug, userBookId: id };
  }

  private async updateStatus(
    entry: HardcoverLibraryEntry,
    matchEditionId: number | null,
    statusId: number,
    slug: string,
  ): Promise<HardcoverUserBook> {
    if (entry.id === null) {
      throw new Error("Hardcover did not return the library entry id for this book.");
    }
    const editionId = entry.userBook.editionId ?? matchEditionId;
    const object: Record<string, unknown> = { status_id: statusId };
    if (editionId !== null) object.edition_id = editionId;
    const data = await this.deps.graphql<Record<string, unknown>>(
      UPDATE_USER_BOOK_STATUS_MUTATION,
      { id: entry.id, object },
    );
    const payload = (data as { update_user_book?: { id?: unknown } | null }).update_user_book;
    if (mutationError(payload) !== null) {
      throw new Error(`Hardcover could not save your status: ${mutationError(payload)}`);
    }
    return { ...entry.userBook, status: STATUS_LABEL_BY_ID[statusId] ?? slug };
  }
}

function libraryStatus(row: ReaderUserBookRow): string | null {
  return row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
}

interface MutationPayload {
  error?: unknown;
  user_book?: ReaderUserBookRow | null;
}

function mutationPayload(data: unknown, key: string): MutationPayload {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Hardcover could not save your rating: no response from Hardcover.");
  }
  const payload = (data as Record<string, unknown>)[key];
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Hardcover could not save your rating: no response from Hardcover.");
  }
  const typed = payload as MutationPayload;
  const error = typed.error;
  if (error !== null && error !== undefined && String(error).trim() !== "") {
    throw new Error(`Hardcover could not save your rating: ${String(error)}`);
  }
  return typed;
}

/** The mutation always selects `user_book`; an empty selection is a failed write. */
function payloadUserBook(payload: MutationPayload): HardcoverUserBook {
  const row = payload.user_book;
  if (row === undefined || row === null) {
    throw new Error("Hardcover could not save your rating: no user book in the response.");
  }
  return {
    rating: numberOrNull(row.rating),
    status: libraryStatus(row),
  };
}
