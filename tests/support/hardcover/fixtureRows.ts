import {
  FIXTURE_STATUS_BY_ID,
  type NormalizedBook,
  type NormalizedRead,
  type NormalizedUserBook,
} from "./fixtureModel";

/** Row builders for the fixture's GraphQL responses (kept out of the state). */

export function statusFields(statusId: number | null): { status: string; slug: string } | null {
  if (statusId === null) return null;
  const definition = FIXTURE_STATUS_BY_ID[statusId];
  return definition ? { status: definition.label, slug: definition.slug } : null;
}

export function mutationUserBook(userBook: NormalizedUserBook): Record<string, unknown> {
  return {
    id: userBook.id,
    edition_id: userBook.editionId,
    rating: userBook.rating,
    user_book_status: statusFields(userBook.statusId),
  };
}

export function readRow(
  book: NormalizedBook | undefined,
  read: NormalizedRead,
): Record<string, unknown> {
  const editionId = read.editionId;
  const edition =
    editionId === null ? undefined : book?.editions.find((candidate) => candidate.id === editionId);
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

export function bookRow(book: NormalizedBook, baseUrl: string): Record<string, unknown> {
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

export function readerRows(
  books: NormalizedBook[],
  userBooks: NormalizedUserBook[],
  bookId: number,
  includeFinished = false,
): Record<string, unknown>[] {
  const book = books.find((candidate) => candidate.id === bookId);
  return userBooks
    .filter((userBook) => userBook.bookId === bookId)
    .map((userBook) => {
      const selected = [...userBook.reads]
        .filter((read) => includeFinished || read.finishedAt === null)
        .sort((left, right) => right.id - left.id)[0];
      return {
        id: userBook.id,
        edition_id: userBook.editionId ?? selected?.editionId ?? null,
        rating: userBook.rating,
        user_book_status: statusFields(userBook.statusId),
        user_book_reads: selected ? [readRow(book, selected)] : [],
      };
    });
}

export function rebuildRows(
  books: NormalizedBook[],
  userBooks: NormalizedUserBook[],
  bookId: number,
): Record<string, unknown>[] {
  const book = books.find((candidate) => candidate.id === bookId);
  return userBooks
    .filter((userBook) => userBook.bookId === bookId)
    .map((userBook) => ({
      id: userBook.id,
      book_id: userBook.bookId,
      edition_id: userBook.editionId,
      rating: userBook.rating,
      user_book_status: statusFields(userBook.statusId),
      user_book_reads: [...userBook.reads]
        .sort((left, right) => right.id - left.id)
        .map((read) => readRow(book, read)),
    }));
}
