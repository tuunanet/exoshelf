import {
  HARDCOVER_PROVIDER,
  INSERT_RATED_USER_BOOK_MUTATION,
  INSERT_STATUS_USER_BOOK_MUTATION,
  READ_STATUS_ID,
  READER_USER_BOOK_QUERY,
  STATUS_ID_BY_SLUG,
  STATUS_LABEL_BY_ID,
  UPDATE_USER_BOOK_RATING_MUTATION,
  UPDATE_USER_BOOK_STATUS_MUTATION,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import { firstMe, numberOrNull } from "./hardcoverFacts";
import { mutationError, type PendingProgress } from "./hardcoverProgressRows";
import type { HardcoverFacts, HardcoverUserBook } from "../shared/hardcoverMatch";
import type { HardcoverRatingRequest, HardcoverStatusRequest } from "../shared/hardcoverRequests";

interface StoredMatch {
  editionId: number | null;
  facts: HardcoverFacts;
}

export interface HardcoverLibraryDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  /** The stored match and cached user book for one book. */
  matchState(bookUid: string): Promise<{
    match: StoredMatch | null;
    userBook?: HardcoverUserBook | null;
  }>;
  /**
   * The verified-account epoch (exoshelf-8sfi.1). Operations capture it
   * before their remote read and drop the cache write when it moved on, so a
   * response fetched for one account is never cached under the next one.
   */
  identity?: { epoch(): number };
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

export function clearRemovalMarker(
  userBook: HardcoverUserBook | null | undefined,
): { removedOnSite: false } | undefined {
  return userBook?.removedOnSite === true ? { removedOnSite: false } : undefined;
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
    const epoch = this.deps.identity?.epoch();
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
    const reshelved = entry !== null || userBook.status !== null;
    await this.writeUserBook(
      request.bookUid,
      userBook,
      reshelved ? clearRemovalMarker(state.userBook) : undefined,
      epoch,
      bookId,
    );
    return userBook;
  }

  /**
   * Write a status the reader picked deliberately: insert the entry when the
   * book is on no shelf, update it in place otherwise, and refresh the cache.
   * Nothing here touches local progress or the read rows; that is the
   * progress sync's business (ADR 0026).
   *
   * The Read pick is the one exception: it queues a finish push before this
   * write, and while that push is queued the sync owns the insert. Inserting
   * here too would send two `insert_user_book` calls for one pick, which
   * duplicates the entry unless the API upserts (it does not document which).
   */
  async setStatus(request: HardcoverStatusRequest): Promise<HardcoverUserBook> {
    const epoch = this.deps.identity?.epoch();
    const state = await this.deps.matchState(request.bookUid);
    const match = state.match;
    if (match === null) throw new Error("This book is not matched to Hardcover.");
    const statusId = STATUS_ID_BY_SLUG[request.status];
    if (statusId === undefined)
      throw new Error(`Hardcover does not know the status ${request.status}.`);
    const bookId = match.facts.hardcoverBookId;
    const editionId = matchEditionId(match);
    // Checked before the entry read: once the push is acked the entry it
    // inserted is visible to the read below, so no ordering loses the write.
    const finishQueued =
      statusId === READ_STATUS_ID && (await this.finishPushQueued(request.bookUid));
    const entry = await this.readEntry(bookId);
    const userBook =
      entry === null
        ? finishQueued
          ? { rating: null, status: statusLabelFor(statusId) }
          : await this.insertStatus(bookId, editionId, statusId)
        : await this.updateStatus(entry, editionId, statusId);
    await this.writeUserBook(
      request.bookUid,
      userBook,
      clearRemovalMarker(state.userBook),
      epoch,
      bookId,
    );
    return userBook;
  }

  /** True while a finished push for this book waits in the outgoing queue. */
  private async finishPushQueued(bookUid: string): Promise<boolean> {
    const row = (await this.deps.sidecar.call("get_pending_provider_progress", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as PendingProgress | null;
    return row !== null && typeof row.queuedAt === "string" && row.progressPercent >= 100;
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

  async writeUserBook(
    bookUid: string,
    userBook: HardcoverUserBook | null,
    options?: { removedOnSite?: boolean },
    fetchedAtEpoch?: number,
    fetchedBookId?: number,
  ): Promise<void> {
    // The verified account moved on while this response was in flight: the
    // data belongs to the previous account and must not be cached under the
    // new one (exoshelf-8sfi.1).
    if (
      fetchedAtEpoch !== undefined &&
      this.deps.identity !== undefined &&
      this.deps.identity.epoch() !== fetchedAtEpoch
    ) {
      return;
    }
    const params: Record<string, unknown> = {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      rating: userBook?.rating ?? null,
      status: userBook?.status ?? null,
    };
    if (fetchedBookId !== undefined) params.hardcoverBookId = fetchedBookId;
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
    if (options?.removedOnSite !== undefined) params.removedOnSite = options.removedOnSite;
    await this.deps.sidecar.call("set_provider_match_user_book", params);
  }

  private async insertRated(
    match: StoredMatch,
    bookId: number,
    rating: number,
  ): Promise<HardcoverUserBook> {
    const editionId = matchEditionId(match);
    const object: Record<string, unknown> = {
      book_id: bookId,
      status_id: WANT_TO_READ_STATUS_ID,
      rating,
    };
    if (editionId !== null) object.edition_id = editionId;
    const data = await this.deps.graphql<Record<string, unknown>>(INSERT_RATED_USER_BOOK_MUTATION, {
      object,
    });
    return payloadUserBook(mutationPayload(data, "insert_user_book", "rating"));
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
    return payloadUserBook(mutationPayload(data, "update_user_book", "rating"));
  }

  private async insertStatus(
    bookId: number,
    editionId: number | null,
    statusId: number,
  ): Promise<HardcoverUserBook> {
    const object: Record<string, unknown> = { book_id: bookId, status_id: statusId };
    if (editionId !== null) object.edition_id = editionId;
    const data = await this.deps.graphql<Record<string, unknown>>(
      INSERT_STATUS_USER_BOOK_MUTATION,
      {
        object,
      },
    );
    const payload = mutationPayload(data, "insert_user_book", "status");
    const id = numberOrNull(payload.id);
    if (id === null) throw new Error("Hardcover did not return the library entry id.");
    return { rating: null, status: statusLabelFor(statusId), userBookId: id };
  }

  private async updateStatus(
    entry: HardcoverLibraryEntry,
    matchEditionId: number | null,
    statusId: number,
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
    mutationPayload(data, "update_user_book", "status");
    return { ...entry.userBook, status: statusLabelFor(statusId) };
  }
}

function libraryStatus(row: ReaderUserBookRow): string | null {
  return row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
}

/** The edition a write targets: the match's edition, else the book's default. */
function matchEditionId(match: StoredMatch): number | null {
  return match.editionId ?? match.facts.edition?.id ?? null;
}

/** The cached label for a validated status id; both status maps cover the same five. */
function statusLabelFor(statusId: number): string {
  return STATUS_LABEL_BY_ID[statusId] ?? String(statusId);
}

interface MutationPayload {
  error?: unknown;
  id?: number | string | null;
  user_book?: ReaderUserBookRow | null;
}

function mutationPayload(data: unknown, key: string, noun: string): MutationPayload {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Hardcover could not save your ${noun}: no response from Hardcover.`);
  }
  const payload = (data as Record<string, unknown>)[key];
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`Hardcover could not save your ${noun}: no response from Hardcover.`);
  }
  const typed = payload as MutationPayload;
  const error = mutationError(typed);
  if (error !== null) {
    throw new Error(`Hardcover could not save your ${noun}: ${error}`);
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
