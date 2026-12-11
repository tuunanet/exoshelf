import {
  BAD_LINK_MESSAGE,
  BOOK_BY_ID_QUERY,
  BOOKS_BY_IDS_QUERY,
  HARDCOVER_PROVIDER,
  INSERT_RATED_USER_BOOK_MUTATION,
  ISBN_BOOKS_QUERY,
  MATCH_MISS_TTL_MS,
  MATCH_SEARCH_PAGE_SIZE,
  MATCH_SUGGESTION_LIMIT,
  NO_BOOK_AT_LINK_MESSAGE,
  READER_USER_BOOK_QUERY,
  SEARCH_IDS_QUERY,
  SLUG_BOOKS_QUERY,
  UPDATE_USER_BOOK_RATING_MUTATION,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import {
  buildFacts,
  cleanIsbn,
  coverUrl,
  firstMe,
  imageMediaType,
  numberId,
  numberOrNull,
  orderByIds,
  parseHardcoverLink,
  primaryAuthor,
  type LinkTarget,
  type RawBook,
} from "./hardcoverFacts";
import type { HardcoverFetch } from "./hardcoverTypes";
import type {
  HardcoverCandidate,
  HardcoverMatchOutcome,
  HardcoverMatchState,
  HardcoverUserBook,
} from "../shared/hardcoverMatch";
import type {
  HardcoverAcceptRequest,
  HardcoverMatchRequest,
  HardcoverPasteRequest,
  HardcoverRatingRequest,
  HardcoverSearchRequest,
  HardcoverUserBookRequest,
} from "../shared/hardcoverRequests";

export interface HardcoverMatchingDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  fetch: HardcoverFetch;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  now?: () => number;
}

interface CoverCache {
  path: string | null;
  bytes: string | null;
  mediaType: string | null;
}

interface StoredState {
  match: HardcoverMatchState["match"];
  missCheckedAt: string | null;
  userBook: HardcoverUserBook | null;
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

export class HardcoverMatcher {
  private readonly deps: HardcoverMatchingDeps;
  private readonly now: () => number;
  private readonly covers = new Map<number, CoverCache>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: HardcoverMatchingDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Auto or manual match attempt; queued so one book runs at a time. */
  matchBook(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome> {
    return this.enqueue(() => this.runMatch(request));
  }

  /** Manual search by title and author; results keep Hardcover's rank. */
  searchBooks(request: HardcoverSearchRequest): Promise<{ candidates: HardcoverCandidate[] }> {
    return this.enqueue(async () => {
      const query = [request.title, request.author].map((part) => part.trim()).join(" ");
      if (query === "") return { candidates: [] };
      return { candidates: await this.candidates(await this.searchCatalog(query)) };
    });
  }

  /** Accept a picked or resolved book: link it and cache its facts. */
  acceptMatch(request: HardcoverAcceptRequest): Promise<Record<string, never>> {
    return this.enqueue(async () => {
      await this.accept(request.bookUid, request.hardcoverBookId);
      return {};
    });
  }

  /** Resolve a pasted Hardcover URL (id form or slug form) and accept it. */
  pasteLink(request: HardcoverPasteRequest): Promise<Record<string, never>> {
    return this.enqueue(async () => {
      const target = parseHardcoverLink(request.url);
      if (target === null) throw new Error(BAD_LINK_MESSAGE);
      const bookId = await this.resolveLink(target);
      if (bookId === null) throw new Error(NO_BOOK_AT_LINK_MESSAGE);
      await this.accept(request.bookUid, bookId);
      return {};
    });
  }

  /** The reader's own library entry for one Hardcover book, or null. */
  readUserBook(request: HardcoverUserBookRequest): Promise<HardcoverUserBook | null> {
    return this.enqueue(async () => {
      const entry = await this.readEntry(request.hardcoverBookId);
      const userBook = entry?.userBook ?? null;
      await this.writeUserBook(request.bookUid, userBook);
      return userBook;
    });
  }

  /**
   * Write the reader's rating to Hardcover: update the library entry, insert
   * one when the book is missing, or clear the rating. Queueing keeps this
   * write behind any in-flight match for the same book.
   */
  setRating(request: HardcoverRatingRequest): Promise<HardcoverUserBook> {
    return this.enqueue(async () => {
      const state = await this.matchState(request.bookUid);
      const match = state.match;
      if (match === null) throw new Error("This book is not matched to Hardcover.");
      const bookId = match.facts.hardcoverBookId;
      const entry = await this.readEntry(bookId);
      let userBook: HardcoverUserBook;
      if (entry === null) {
        userBook =
          request.rating === null
            ? { rating: null, status: null }
            : await this.insertRated(bookId, match, request.rating);
      } else {
        userBook = await this.updateRated(entry, request.rating);
      }
      await this.writeUserBook(request.bookUid, userBook);
      return userBook;
    });
  }

  /** The reader's library row, or null when the book is not in their library. */
  private async readEntry(bookId: number): Promise<HardcoverLibraryEntry | null> {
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

  private async insertRated(
    bookId: number,
    match: NonNullable<StoredState["match"]>,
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

  private async writeUserBook(bookUid: string, userBook: HardcoverUserBook | null): Promise<void> {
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

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async runMatch(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome> {
    const state = await this.matchState(request.bookUid);
    if (state.match) return { outcome: "linked" };

    const remoteId = await this.linkedRemoteId(request.bookUid);
    if (remoteId !== null) {
      const backfillId = Number(remoteId);
      if (Number.isSafeInteger(backfillId) && backfillId > 0) {
        await this.accept(request.bookUid, backfillId);
        return { outcome: "linked" };
      }
    }
    if (this.missFresh(state.missCheckedAt)) return { outcome: "not-found" };

    const isbn = cleanIsbn(request.isbn);
    if (isbn !== null) {
      const found = await this.bookRows(ISBN_BOOKS_QUERY, { isbn });
      const bookId = found.length === 1 ? numberId(found[0]) : null;
      if (bookId !== null) {
        await this.accept(request.bookUid, bookId);
        return { outcome: "linked" };
      }
      if (found.length > 1) {
        return { outcome: "suggestions", candidates: await this.candidates(found) };
      }
    }

    const query = [request.title, request.author].map((part) => part?.trim() ?? "").join(" ");
    if (query !== "") {
      const found = await this.searchCatalog(query);
      if (found.length > 0) {
        return { outcome: "suggestions", candidates: await this.candidates(found) };
      }
    }

    await this.deps.sidecar.call("record_provider_match_miss", {
      bookUid: request.bookUid,
      provider: HARDCOVER_PROVIDER,
    });
    return { outcome: "not-found" };
  }

  private async searchCatalog(query: string): Promise<RawBook[]> {
    const data = await this.deps.graphql<{ search?: { ids?: number[] | null } | null }>(
      SEARCH_IDS_QUERY,
      { q: query, limit: MATCH_SEARCH_PAGE_SIZE, page: 1 },
    );
    const ids = (data.search?.ids ?? []).filter((id) => Number.isSafeInteger(id) && id > 0);
    if (ids.length === 0) return [];
    const books = await this.bookRows(BOOKS_BY_IDS_QUERY, { ids });
    return orderByIds(books, ids).slice(0, MATCH_SUGGESTION_LIMIT);
  }

  /** One catalog read: the response envelope carries the rows under `books`. */
  private async bookRows(query: string, variables: Record<string, unknown>): Promise<RawBook[]> {
    const data = await this.deps.graphql<{ books?: RawBook[] | null }>(query, variables);
    return Array.isArray(data.books) ? data.books : [];
  }

  private async resolveLink(target: LinkTarget): Promise<number | null> {
    if (target.kind === "id") return target.id;
    const found = await this.bookRows(SLUG_BOOKS_QUERY, { slug: target.slug });
    return found.length > 0 ? numberId(found[0]) : null;
  }

  private async accept(bookUid: string, hardcoverBookId: number): Promise<void> {
    const found = await this.bookRows(BOOK_BY_ID_QUERY, { id: hardcoverBookId });
    const book = found[0];
    const bookId = numberId(book);
    if (book === undefined || bookId === null) {
      throw new Error(`Hardcover has no book ${hardcoverBookId}.`);
    }
    const facts = buildFacts(book, bookId);
    const cover = await this.coverFor(book, bookId);
    await this.deps.sidecar.call("link_provider_book", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      remoteId: String(bookId),
    });
    const params: Record<string, unknown> = {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      editionId: facts.edition?.id ?? null,
      facts,
    };
    if (cover.bytes !== null && cover.mediaType !== null) {
      params.coverBytes = cover.bytes;
      params.coverMediaType = cover.mediaType;
    }
    const stored = await this.deps.sidecar.call("set_provider_match", params);
    const storedPath = storedState(stored)?.match?.coverPath ?? null;
    if (storedPath !== null) this.rememberCover(bookId, { ...cover, path: storedPath });
  }

  /** The accepted match stores bytes; suggestions cache them for a later accept. */
  private async coverFor(
    book: RawBook,
    bookId: number,
  ): Promise<{ path: string | null; bytes: string | null; mediaType: string | null }> {
    const cached = this.covers.get(bookId);
    if (cached !== undefined && cached.bytes !== null) return cached;
    const url = coverUrl(book);
    if (url === null) return cached ?? { path: null, bytes: null, mediaType: null };
    const downloaded = await this.downloadCover(url);
    if (downloaded === null) return cached ?? { path: null, bytes: null, mediaType: null };
    const entry: CoverCache = { path: null, ...downloaded };
    this.covers.set(bookId, entry);
    return entry;
  }

  private async coverPathFor(book: RawBook, bookId: number): Promise<string | null> {
    const cover = await this.coverFor(book, bookId);
    if (cover.path !== null) return cover.path;
    if (cover.bytes === null || cover.mediaType === null) return null;
    const reply = await this.deps.sidecar.call("cache_provider_cover", {
      bytes: cover.bytes,
      mediaType: cover.mediaType,
    });
    const path = coverPathOf(reply);
    if (path !== null) this.rememberCover(bookId, { ...cover, path });
    return path;
  }

  private rememberCover(bookId: number, cover: CoverCache): void {
    const cached = this.covers.get(bookId);
    this.covers.set(bookId, {
      path: cover.path ?? cached?.path ?? null,
      bytes: cover.bytes ?? cached?.bytes ?? null,
      mediaType: cover.mediaType ?? cached?.mediaType ?? null,
    });
  }

  private async downloadCover(url: string): Promise<{ bytes: string; mediaType: string } | null> {
    try {
      const response = await this.deps.fetch(url);
      if (!response.ok) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) return null;
      const mediaType = imageMediaType(buffer, response.headers.get("content-type"));
      if (mediaType === null) return null;
      return { bytes: buffer.toString("base64"), mediaType };
    } catch {
      return null;
    }
  }

  private async candidates(books: RawBook[]): Promise<HardcoverCandidate[]> {
    const picked: HardcoverCandidate[] = [];
    for (const book of books.slice(0, MATCH_SUGGESTION_LIMIT)) {
      const bookId = numberId(book);
      if (bookId === null) continue;
      picked.push({
        hardcoverBookId: bookId,
        title: typeof book.title === "string" ? book.title : "",
        author: primaryAuthor(book),
        year: numberOrNull(book.release_year),
        coverPath: await this.coverPathFor(book, bookId),
      });
    }
    return picked;
  }

  private async matchState(bookUid: string): Promise<StoredState> {
    const state = (await this.deps.sidecar.call("get_provider_match_state", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as Partial<StoredState> | null;
    return {
      match: state?.match ?? null,
      missCheckedAt: state?.missCheckedAt ?? null,
      userBook: state?.userBook ?? null,
    };
  }

  private async linkedRemoteId(bookUid: string): Promise<string | null> {
    const links = (await this.deps.sidecar.call("list_provider_links", { bookUid })) as Array<{
      provider?: string;
      remoteId?: string;
    }> | null;
    const link = (links ?? []).find((entry) => entry.provider === HARDCOVER_PROVIDER);
    return typeof link?.remoteId === "string" ? link.remoteId : null;
  }

  private missFresh(checkedAt: string | null): boolean {
    if (checkedAt === null) return false;
    const at = Date.parse(checkedAt);
    if (!Number.isFinite(at)) return false;
    return this.now() - at < MATCH_MISS_TTL_MS;
  }
}

function coverPathOf(reply: unknown): string | null {
  if (reply === null || typeof reply !== "object") return null;
  const path = (reply as { path?: unknown }).path;
  return typeof path === "string" ? path : null;
}

interface MutationPayload {
  error?: unknown;
  user_book?: ReaderUserBookRow | null;
}

function libraryStatus(row: ReaderUserBookRow): string | null {
  return row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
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

function storedState(reply: unknown): Partial<StoredState> | null {
  if (reply === null || typeof reply !== "object") return null;
  return reply as Partial<StoredState>;
}
