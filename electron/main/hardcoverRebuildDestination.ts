import type { HardcoverRebuildDestinationEntry } from "../shared/hardcoverRebuild";
import { REBUILD_DESTINATION_QUERY } from "./hardcoverConstants";
import { firstMe, numberOrNull } from "./hardcoverFacts";

interface RebuildDestinationDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

interface ReadRow {
  id?: unknown;
  progress?: unknown;
  progress_pages?: unknown;
  edition_id?: unknown;
  started_at?: unknown;
  finished_at?: unknown;
}

interface EntryRow {
  id?: unknown;
  book_id?: unknown;
  edition_id?: unknown;
  rating?: unknown;
  user_book_status?: { status?: unknown; slug?: unknown } | null;
  user_book_reads?: unknown;
}

interface MeRow {
  user_books?: unknown;
}

function requiredId(value: unknown, field: string): number {
  const id = numberOrNull(value);
  if (id === null || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Hardcover destination returned an invalid ${field}.`);
  }
  return id;
}

function optionalId(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  return requiredId(value, field);
}

function optionalNumber(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = numberOrNull(value);
  if (parsed === null) throw new Error(`Hardcover destination returned an invalid ${field}.`);
  return parsed;
}

function optionalDate(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`Hardcover destination returned an invalid ${field}.`);
  }
  return value;
}

function optionalStatus(row: EntryRow): string | null {
  const value = row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error("Hardcover destination returned an invalid status.");
  }
  return value;
}

function mapRead(row: ReadRow) {
  return {
    id: requiredId(row.id, "read id"),
    progress: optionalNumber(row.progress, "progress"),
    progressPages: optionalNumber(row.progress_pages, "page position"),
    editionId: optionalId(row.edition_id, "read edition id"),
    startedAt: optionalDate(row.started_at, "start date"),
    finishedAt: optionalDate(row.finished_at, "finish date"),
  };
}

export class HardcoverRebuildDestination {
  constructor(private readonly deps: RebuildDestinationDeps) {}

  async readDestination(bookId: number): Promise<HardcoverRebuildDestinationEntry[]> {
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      throw new Error("Hardcover destination book id is invalid.");
    }
    const data = await this.deps.graphql<{ me?: MeRow | MeRow[] | null }>(
      REBUILD_DESTINATION_QUERY,
      { bookId },
    );
    const me = firstMe(data);
    if (me === null) {
      throw new Error("Hardcover destination response was malformed.");
    }
    return parseDestinationEntryRows(me.user_books, bookId);
  }
}

/**
 * Rows to entries for one book. Throws on any malformed row or a row bound
 * to another book, so a caller can fail closed for just this book.
 */
export function parseDestinationEntryRows(
  rows: unknown,
  bookId: number,
): HardcoverRebuildDestinationEntry[] {
  if (!Array.isArray(rows)) {
    throw new Error("Hardcover destination response was malformed.");
  }
  return rows.map((value) => {
    const row = value as EntryRow;
    const id = requiredId(row.id, "entry id");
    const rowBookId = requiredId(row.book_id, "book id");
    if (rowBookId !== bookId) {
      throw new Error("Hardcover destination returned a different book.");
    }
    if (!Array.isArray(row.user_book_reads)) {
      throw new Error("Hardcover destination returned invalid reads.");
    }
    return {
      bookId: rowBookId,
      id,
      status: optionalStatus(row),
      rating: optionalNumber(row.rating, "rating"),
      editionId: optionalId(row.edition_id, "edition id"),
      reads: row.user_book_reads.map((read) => mapRead(read as ReadRow)),
    };
  });
}
