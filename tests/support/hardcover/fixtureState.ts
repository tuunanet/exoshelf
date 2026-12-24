import type { GraphqlReply } from "./fakeHardcoverServer";
import {
  FIXTURE_STATUS_BY_ID,
  asRecord,
  hasOwn,
  normalizeBook,
  numberOrNull,
  statusIdFromSeed,
  stringOrNull,
  type HardcoverFixtureScenario,
  type HardcoverFixtureSnapshot,
  type HardcoverFixtureUserBook,
  type NormalizedBook,
  type NormalizedRead,
  type NormalizedUserBook,
} from "./fixtureModel";

export type {
  HardcoverFixtureAccount,
  HardcoverFixtureBook,
  HardcoverFixtureEdition,
  HardcoverFixtureRead,
  HardcoverFixtureScenario,
  HardcoverFixtureStatus,
  HardcoverFixtureUserBook,
  HardcoverFixtureSnapshot,
  NormalizedUserBook,
} from "./fixtureModel";

/** The account id the single-account shorthand gets. */
export const DEFAULT_FIXTURE_ACCOUNT_ID = 101;

export function operationOf(query: string): string {
  const named = /\b(?:query|mutation)\s+(\w+)/.exec(query);
  if (named?.[1]) return named[1];
  if (/\bme\b/.test(query) && /\busername\b/.test(query)) return "Me";
  return "unknown";
}

function ok(data: unknown): GraphqlReply {
  return { status: 200, body: { data } };
}

function fail(message: string): GraphqlReply {
  return { status: 200, body: { errors: [{ message }] } };
}

interface FixtureAccount {
  id: number;
  username: string;
  userBooks: NormalizedUserBook[];
}

export class HardcoverFixtureState {
  private accounts: FixtureAccount[] = [];
  private activeAccountId = DEFAULT_FIXTURE_ACCOUNT_ID;
  private books: NormalizedBook[] = [];
  private nextUserBookId = 5000;
  private nextReadId = 7000;

  reset(scenario: HardcoverFixtureScenario): void {
    this.pendingAccountId = null;
    this.books = (scenario.books ?? []).map(normalizeBook);
    this.accounts = [];
    this.nextUserBookId = 5000;
    this.nextReadId = 7000;
    if ((scenario.accounts ?? []).length > 0) {
      for (const account of scenario.accounts ?? []) {
        this.accounts.push({
          id: account.id,
          username: account.username,
          userBooks: [],
        });
        this.seedUserBooks(account.id, account.userBooks ?? []);
      }
      this.activeAccountId = scenario.accounts![0]!.id;
    } else {
      this.accounts.push({
        id: DEFAULT_FIXTURE_ACCOUNT_ID,
        username: scenario.username ?? "Reader",
        userBooks: [],
      });
      this.activeAccountId = DEFAULT_FIXTURE_ACCOUNT_ID;
      this.seedUserBooks(DEFAULT_FIXTURE_ACCOUNT_ID, scenario.userBooks ?? []);
    }
  }

  private seedUserBooks(accountId: number, seeds: HardcoverFixtureUserBook[]): void {
    const account = this.account(accountId);
    for (const seed of seeds) {
      account.userBooks.push(this.seedUserBook(seed));
    }
  }

  private seedUserBook(seed: HardcoverFixtureUserBook): NormalizedUserBook {
    let maxUserBookId = 4999;
    let maxReadId = 6999;
    for (const account of this.accounts) {
      for (const userBook of account.userBooks) {
        maxUserBookId = Math.max(maxUserBookId, userBook.id);
        for (const read of userBook.reads) maxReadId = Math.max(maxReadId, read.id);
      }
    }
    const id = seed.id ?? maxUserBookId + 1;
    const reads = (seed.reads ?? []).map((read) => ({
      id: read.id ?? ++maxReadId,
      editionId: read.editionId ?? null,
      progress: read.progress ?? null,
      progressPages: read.progressPages ?? null,
      startedAt: read.startedAt ?? null,
      finishedAt: read.finishedAt ?? null,
    }));
    return {
      id,
      bookId: seed.bookId,
      editionId: seed.editionId ?? reads[0]?.editionId ?? null,
      statusId: statusIdFromSeed(seed.status, seed.statusId),
      rating: seed.rating ?? null,
      reads,
    };
  }

  /** The account the next authorization-code grant will sign in. */
  switchAccount(accountId: number): void {
    if (!this.accounts.some((account) => account.id === accountId)) {
      throw new Error(`fixture Hardcover has no account ${accountId}`);
    }
    this.pendingAccountId = accountId;
  }

  private pendingAccountId: number | null = null;

  /** The authorization-code grant activates the account chosen for it. */
  activatePendingAccount(): void {
    if (this.pendingAccountId !== null) {
      this.activeAccountId = this.pendingAccountId;
      this.pendingAccountId = null;
    }
  }

  renameActive(username: string): void {
    this.activeAccount().username = username;
  }

  private account(accountId: number): FixtureAccount {
    const account = this.accounts.find((candidate) => candidate.id === accountId);
    if (account === undefined) throw new Error(`fixture Hardcover has no account ${accountId}`);
    return account;
  }

  private activeAccount(): FixtureAccount {
    return this.account(this.activeAccountId);
  }

  snapshot(): HardcoverFixtureSnapshot {
    return {
      userBooks: this.activeAccount().userBooks.map((userBook) => ({
        ...userBook,
        reads: userBook.reads.map((read) => ({ ...read })),
      })),
    };
  }

  /** The active account's entry for one book (the previous assertion shape). */
  userBookFor(bookId: number): NormalizedUserBook | null {
    return this.userBookForAccount(this.activeAccountId, bookId);
  }

  /** One account's entry for one book: what that account received. */
  userBookForAccount(accountId: number, bookId: number): NormalizedUserBook | null {
    return this.account(accountId).userBooks.find((userBook) => userBook.bookId === bookId) ?? null;
  }

  /** Every entry one account holds: the write record journeys assert on. */
  userBooksOf(accountId: number): NormalizedUserBook[] {
    return this.account(accountId).userBooks.map((userBook) => ({
      ...userBook,
      reads: userBook.reads.map((read) => ({ ...read })),
    }));
  }

  removeUserBooks(bookId: number): void {
    const account = this.activeAccount();
    account.userBooks = account.userBooks.filter((userBook) => userBook.bookId !== bookId);
  }

  private bookRow(book: NormalizedBook, baseUrl: string): Record<string, unknown> {
    const coverUrl = book.cover === null ? null : `${baseUrl}/covers/${book.cover}`;
    return {
      id: book.id,
      title: book.title,
      subtitle: book.subtitle,
      description: book.description,
      slug: book.slug,
      release_year: book.releaseYear,
      release_date: book.releaseDate,
      rating: book.rating,
      ratings_count: book.ratingsCount,
      cached_tags: { Genre: book.genres },
      image: coverUrl === null ? null : { url: coverUrl },
      cached_image: coverUrl === null ? null : { url: coverUrl },
      contributions: book.authors.map((name) => ({
        contribution: "Author",
        author: { name },
      })),
      book_series: book.series
        ? [{ position: book.series.position, series: { name: book.series.name } }]
        : [],
      featured_book_series: book.series
        ? { position: book.series.position, series: { name: book.series.name } }
        : null,
      editions: book.editions.map((edition) => ({
        id: edition.id,
        edition_format: edition.format,
        reading_format_id: edition.readingFormatId,
        audio_seconds: edition.audioSeconds,
        pages: edition.pages,
        release_year: edition.releaseYear,
        isbn_10: edition.isbn10,
        isbn_13: edition.isbn13,
        subtitle: edition.subtitle,
        release_date: edition.releaseDate,
        language: edition.language,
        users_read_count: edition.usersReadCount,
        publisher: edition.publisher === null ? null : { name: edition.publisher },
      })),
    };
  }

  private statusFields(statusId: number | null): { status: string; slug: string } | null {
    if (statusId === null) return null;
    const definition = FIXTURE_STATUS_BY_ID[statusId];
    return definition ? { status: definition.label, slug: definition.slug } : null;
  }

  private mutationUserBook(userBook: NormalizedUserBook): Record<string, unknown> {
    return {
      id: userBook.id,
      edition_id: userBook.editionId,
      rating: userBook.rating,
      user_book_status: this.statusFields(userBook.statusId),
    };
  }

  private readRow(book: NormalizedBook | undefined, read: NormalizedRead): Record<string, unknown> {
    const editionId = read.editionId;
    const edition =
      editionId === null
        ? undefined
        : book?.editions.find((candidate) => candidate.id === editionId);
    return {
      id: read.id,
      progress: read.progress,
      progress_pages: read.progressPages,
      edition_id: editionId,
      started_at: read.startedAt,
      finished_at: read.finishedAt,
      edition:
        edition === undefined
          ? null
          : {
              id: edition.id,
              pages: edition.pages,
              edition_format: edition.format,
              reading_format_id: edition.readingFormatId,
              audio_seconds: edition.audioSeconds,
            },
    };
  }

  private readerRows(accountId: number, bookId: number): Record<string, unknown>[] {
    const book = this.books.find((candidate) => candidate.id === bookId);
    return this.account(accountId)
      .userBooks.filter((userBook) => userBook.bookId === bookId)
      .map((userBook) => {
        const openRead = [...userBook.reads]
          .filter((read) => read.finishedAt === null)
          .sort((left, right) => right.id - left.id)[0];
        return {
          id: userBook.id,
          edition_id: userBook.editionId ?? openRead?.editionId ?? null,
          rating: userBook.rating,
          user_book_status: this.statusFields(userBook.statusId),
          user_book_reads: openRead ? [this.readRow(book, openRead)] : [],
        };
      });
  }

  private rebuildRows(accountId: number, bookId: number): Record<string, unknown>[] {
    const book = this.books.find((candidate) => candidate.id === bookId);
    return this.account(accountId)
      .userBooks.filter((userBook) => userBook.bookId === bookId)
      .map((userBook) => ({
        id: userBook.id,
        book_id: userBook.bookId,
        edition_id: userBook.editionId,
        rating: userBook.rating,
        user_book_status: this.statusFields(userBook.statusId),
        user_book_reads: [...userBook.reads]
          .sort((left, right) => right.id - left.id)
          .map((read) => this.readRow(book, read)),
      }));
  }

  private insertUserBook(object: Record<string, unknown>): Record<string, unknown> {
    const bookId = numberOrNull(object.book_id);
    if (bookId === null || !this.books.some((book) => book.id === bookId)) {
      return { error: "book not found", id: null, user_book: null };
    }
    const userBook: NormalizedUserBook = {
      id: this.nextUserBookId++,
      bookId,
      editionId: numberOrNull(object.edition_id),
      statusId: numberOrNull(object.status_id),
      rating: hasOwn(object, "rating") ? numberOrNull(object.rating) : null,
      reads: [],
    };
    this.activeAccount().userBooks.push(userBook);
    return { error: null, id: userBook.id, user_book: this.mutationUserBook(userBook) };
  }

  private updateUserBook(
    id: number | null,
    object: Record<string, unknown>,
  ): Record<string, unknown> {
    const userBook =
      id === null
        ? undefined
        : this.activeAccount().userBooks.find((candidate) => candidate.id === id);
    if (userBook === undefined) return { error: "user book not found", id: null, user_book: null };
    if (hasOwn(object, "status_id")) userBook.statusId = numberOrNull(object.status_id);
    if (hasOwn(object, "rating")) userBook.rating = numberOrNull(object.rating);
    if (hasOwn(object, "edition_id")) userBook.editionId = numberOrNull(object.edition_id);
    return { error: null, id: userBook.id, user_book: this.mutationUserBook(userBook) };
  }

  private insertRead(
    userBookId: number | null,
    input: Record<string, unknown>,
  ): Record<string, unknown> {
    const userBook =
      userBookId === null
        ? undefined
        : this.activeAccount().userBooks.find((candidate) => candidate.id === userBookId);
    if (userBook === undefined) {
      return { error: "user book not found", id: null, user_book_read: null };
    }
    const read: NormalizedRead = {
      id: this.nextReadId++,
      editionId: numberOrNull(input.edition_id) ?? userBook.editionId,
      progress: numberOrNull(input.progress),
      progressPages: numberOrNull(input.progress_pages),
      startedAt: stringOrNull(input.started_at),
      finishedAt: stringOrNull(input.finished_at),
    };
    userBook.reads.push(read);
    return {
      error: null,
      id: read.id,
      user_book_read: {
        id: read.id,
        progress_pages: read.progressPages,
        finished_at: read.finishedAt,
      },
    };
  }

  private updateRead(id: number | null, object: Record<string, unknown>): Record<string, unknown> {
    for (const userBook of this.activeAccount().userBooks) {
      const read =
        id === null ? undefined : userBook.reads.find((candidate) => candidate.id === id);
      if (read === undefined) continue;
      if (hasOwn(object, "progress_pages"))
        read.progressPages = numberOrNull(object.progress_pages);
      if (hasOwn(object, "progress")) read.progress = numberOrNull(object.progress);
      if (hasOwn(object, "edition_id")) read.editionId = numberOrNull(object.edition_id);
      if (hasOwn(object, "started_at")) read.startedAt = stringOrNull(object.started_at);
      if (hasOwn(object, "finished_at")) read.finishedAt = stringOrNull(object.finished_at);
      return {
        error: null,
        id: read.id,
        user_book_read: {
          id: read.id,
          progress_pages: read.progressPages,
          finished_at: read.finishedAt,
        },
      };
    }
    return { error: "read not found", id: null, user_book_read: null };
  }

  respond(
    request: { query: string; variables?: Record<string, unknown> },
    baseUrl: string,
  ): GraphqlReply {
    const query = request.query ?? "";
    const variables = request.variables ?? {};
    const operation = operationOf(query);
    const bookRow = (book: NormalizedBook) => this.bookRow(book, baseUrl);
    switch (operation) {
      case "Me":
        return ok({
          me: [
            {
              id: this.activeAccountId,
              username: this.activeAccount().username,
              onboarded: true,
            },
          ],
        });
      case "SearchIds": {
        const words = String(variables.q ?? "")
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        const limit = Math.max(1, numberOrNull(variables.limit) ?? 10);
        const page = Math.max(1, numberOrNull(variables.page) ?? 1);
        const matched = this.books.filter((book) => {
          const haystack =
            `${book.title} ${book.authors.join(" ")} ${book.slug ?? ""}`.toLowerCase();
          return words.length > 0 && words.every((word) => haystack.includes(word));
        });
        const start = (page - 1) * limit;
        return ok({ search: { ids: matched.slice(start, start + limit).map((book) => book.id) } });
      }
      case "BooksByIsbn": {
        const isbn = String(variables.isbn ?? "");
        return ok({
          books: this.books
            .filter((book) =>
              book.editions.some((edition) => edition.isbn13 === isbn || edition.isbn10 === isbn),
            )
            .map(bookRow),
        });
      }
      case "BooksByIds": {
        const ids = Array.isArray(variables.ids)
          ? variables.ids.map((id) => numberOrNull(id)).filter((id): id is number => id !== null)
          : [];
        return ok({ books: this.books.filter((book) => ids.includes(book.id)).map(bookRow) });
      }
      case "BookById":
      case "HardcoverComparison": {
        const id = numberOrNull(variables.id);
        return ok({ books: this.books.filter((book) => book.id === id).map(bookRow) });
      }
      case "BooksBySlug": {
        const slug = String(variables.slug ?? "");
        return ok({ books: this.books.filter((book) => book.slug === slug).map(bookRow) });
      }
      case "ReaderUserBook":
      case "ReaderProgress": {
        const bookId = numberOrNull(variables.bookId);
        return ok({
          me: [
            {
              user_books: bookId === null ? [] : this.readerRows(this.activeAccountId, bookId),
            },
          ],
        });
      }
      case "RebuildDestination": {
        const bookId = numberOrNull(variables.bookId);
        return ok({
          me: [
            {
              user_books: bookId === null ? [] : this.rebuildRows(this.activeAccountId, bookId),
            },
          ],
        });
      }
      case "InsertProgressUserBook":
      case "InsertStatusUserBook":
      case "InsertRatedUserBook":
        return ok({ insert_user_book: this.insertUserBook(asRecord(variables.object)) });
      case "UpdateUserBookStatus":
      case "UpdateUserBookRating":
        return ok({
          update_user_book: this.updateUserBook(
            numberOrNull(variables.id),
            asRecord(variables.object),
          ),
        });
      case "InsertUserBookRead":
        return ok({
          insert_user_book_read: this.insertRead(
            numberOrNull(variables.userBookId),
            asRecord(variables.userBookRead),
          ),
        });
      case "UpdateUserBookRead":
        return ok({
          update_user_book_read: this.updateRead(
            numberOrNull(variables.id),
            asRecord(variables.object),
          ),
        });
      default:
        return fail(`fake Hardcover: unsupported operation ${operation}`);
    }
  }
}
