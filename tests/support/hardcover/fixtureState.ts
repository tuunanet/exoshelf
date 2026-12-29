import type { GraphqlReply } from "./fakeHardcoverServer";
import {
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
import { bookRow as buildBookRow, mutationUserBook, readerRows, rebuildRows } from "./fixtureRows";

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

export const DEFAULT_FIXTURE_ACCOUNT_ID = 101;

export function operationOf(query: string): string {
  const named = /\b(?:query|mutation)\s+(\w+)/.exec(query);
  if (named?.[1]) return named[1];
  if (/\bme\b/.test(query) && /\busername\b/.test(query)) return "Me";
  return "unknown";
}

/**
 * The alias and variable each RebuildDestinations lookup carries: `b0` is
 * the response key, its variable holds the book id.
 */
export function rebuildDestinationAliases(
  query: string,
): Array<{ alias: string; variable: string }> {
  const aliases: Array<{ alias: string; variable: string }> = [];
  const pattern = /(\w+): user_books\(where: \{ book_id: \{ _eq: \$(\w+) \} \}\)/g;
  for (const match of query.matchAll(pattern)) {
    aliases.push({ alias: match[1]!, variable: match[2]! });
  }
  return aliases;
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

  userBookFor(bookId: number): NormalizedUserBook | null {
    return this.userBookForAccount(this.activeAccountId, bookId);
  }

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
    if (userBook.statusId === 2) this.startNewRead(userBook);
    else if (userBook.statusId === 3) this.finishOpenRead(userBook);
    return { error: null, id: userBook.id, user_book: mutationUserBook(userBook) };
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
    if (hasOwn(object, "edition_id")) userBook.editionId = numberOrNull(object.edition_id);
    const previousStatusId = userBook.statusId;
    if (hasOwn(object, "status_id")) {
      userBook.statusId = numberOrNull(object.status_id);
      if (userBook.statusId === 3 && previousStatusId !== 3) this.finishOpenRead(userBook);
      else if (userBook.statusId === 2) this.startNewRead(userBook);
    }
    if (hasOwn(object, "rating")) userBook.rating = numberOrNull(object.rating);
    return { error: null, id: userBook.id, user_book: mutationUserBook(userBook) };
  }

  private openReads(userBook: NormalizedUserBook): NormalizedRead[] {
    return userBook.reads.filter((read) => read.finishedAt === null);
  }

  private editionPages(userBook: NormalizedUserBook): number | null {
    const book = this.books.find((candidate) => candidate.id === userBook.bookId);
    const edition = book?.editions.find((candidate) => candidate.id === userBook.editionId);
    return edition?.pages ?? null;
  }

  // Live API (probed 2026-12-29): status 2 starts an undated-position open read,
  // status 3 closes the latest open read in place, 1/4/5 touch no read rows.
  private startNewRead(userBook: NormalizedUserBook): void {
    userBook.reads.push({
      id: this.nextReadId++,
      editionId: userBook.editionId,
      progress: null,
      progressPages: null,
      startedAt: new Date().toISOString().slice(0, 10),
      finishedAt: null,
    });
  }

  private finishOpenRead(userBook: NormalizedUserBook): void {
    const open = this.openReads(userBook);
    const pages = this.editionPages(userBook);
    const target = open.sort((left, right) => left.id - right.id).at(-1);
    if (target === undefined) {
      userBook.reads.push({
        id: this.nextReadId++,
        editionId: userBook.editionId,
        progress: 100,
        progressPages: pages,
        startedAt: null,
        finishedAt: new Date().toISOString().slice(0, 10),
      });
      return;
    }
    target.progress = 100;
    target.progressPages = pages;
    target.finishedAt = new Date().toISOString().slice(0, 10);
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
    const editionId = numberOrNull(input.edition_id) ?? userBook.editionId;
    const finishedAt = stringOrNull(input.finished_at);
    const read: NormalizedRead = {
      id: this.nextReadId++,
      editionId,
      progress: finishedAt !== null ? 100 : numberOrNull(input.progress),
      progressPages:
        finishedAt !== null
          ? (this.books
              .find((book) => book.id === userBook.bookId)
              ?.editions.find((edition) => edition.id === editionId)?.pages ??
            numberOrNull(input.progress_pages))
          : numberOrNull(input.progress_pages),
      startedAt: stringOrNull(input.started_at),
      finishedAt,
    };
    userBook.reads.push(read);
    return {
      error: null,
      id: read.id,
      user_book_read: {
        id: read.id,
        progress_pages: read.progressPages,
        started_at: read.startedAt,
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
          started_at: read.startedAt,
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
    const bookRow = (book: NormalizedBook) => buildBookRow(book, baseUrl);
    switch (operation) {
      case "Me":
      case "RebuildIdentity":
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
      case "ReaderLatestRead":
      case "ReaderUserBook":
      case "ReaderProgress": {
        const bookId = numberOrNull(variables.bookId);
        const includeFinished = operation === "ReaderLatestRead";
        return ok({
          me: [
            {
              user_books:
                bookId === null
                  ? []
                  : readerRows(this.books, this.activeAccount().userBooks, bookId, includeFinished),
            },
          ],
        });
      }
      case "RebuildDestination": {
        const bookId = numberOrNull(variables.bookId);
        return ok({
          me: [
            {
              user_books:
                bookId === null
                  ? []
                  : rebuildRows(this.books, this.activeAccount().userBooks, bookId),
            },
          ],
        });
      }
      case "RebuildDestinations": {
        const me: Record<string, unknown> = {};
        for (const { alias, variable } of rebuildDestinationAliases(query)) {
          const bookId = numberOrNull(variables[variable]);
          me[alias] =
            bookId === null ? [] : rebuildRows(this.books, this.activeAccount().userBooks, bookId);
        }
        return ok({ me: [me] });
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
