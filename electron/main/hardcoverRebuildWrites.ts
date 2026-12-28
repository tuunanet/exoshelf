import {
  INSERT_STATUS_USER_BOOK_MUTATION,
  INSERT_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_STATUS_MUTATION,
} from "./hardcoverConstants";
import { numberOrNull } from "./hardcoverFacts";
import { mutationError } from "./hardcoverProgressRows";

type Graphql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

interface ReadEcho {
  error?: unknown;
  errors?: unknown;
  user_book_read?: {
    id?: unknown;
    progress_pages?: unknown;
    started_at?: unknown;
    finished_at?: unknown;
  } | null;
}

interface UserBookEcho {
  error?: unknown;
  errors?: unknown;
  id?: unknown;
}

/**
 * The only writes the rebuild approval may make (exoshelf-8sfi.5): one read
 * inserted with an empty DatesReadInput — no started_at, no finished_at — and
 * progress pages written separately. The echo must stay undated; a date that
 * appears anyway fails closed instead of becoming fabricated history.
 */
export async function insertUndatedRead(graphql: Graphql, userBookId: number): Promise<number> {
  const data = await graphql<Record<string, ReadEcho | null>>(INSERT_USER_BOOK_READ_MUTATION, {
    userBookId,
    userBookRead: {},
  });
  const payload = data.insert_user_book_read ?? null;
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
  const readId = numberOrNull(payload?.user_book_read?.id);
  if (readId === null || readId <= 0) {
    throw new Error("Hardcover did not return the reading session.");
  }
  assertUndated(payload);
  return readId;
}

export async function fillReadPosition(
  graphql: Graphql,
  readId: number,
  page: number,
): Promise<void> {
  const data = await graphql<Record<string, ReadEcho | null>>(UPDATE_USER_BOOK_READ_MUTATION, {
    id: readId,
    object: { progress_pages: page },
  });
  const payload = data.update_user_book_read ?? null;
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
  if (numberOrNull(payload?.user_book_read?.progress_pages) !== page) {
    throw new Error("Hardcover did not save the position.");
  }
  assertUndated(payload);
}

/**
 * Create the one missing entry an approval covers (exoshelf-8sfi.4). The
 * approved status and the matched edition ride the same insert, so a lost
 * response can still leave the entry exactly as approved for a retry to find.
 */
export interface CreateEntryInput {
  bookId: number;
  statusId: number;
  editionId: number | null;
}

export async function createEntry(graphql: Graphql, input: CreateEntryInput): Promise<number> {
  const object: Record<string, unknown> = {
    book_id: input.bookId,
    status_id: input.statusId,
  };
  if (input.editionId !== null) object.edition_id = input.editionId;
  const data = await graphql<Record<string, UserBookEcho | null>>(
    INSERT_STATUS_USER_BOOK_MUTATION,
    {
      object,
    },
  );
  const payload = data.insert_user_book ?? null;
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not add the entry: ${error}`);
  const userBookId = numberOrNull(payload?.id);
  if (userBookId === null || userBookId <= 0) {
    throw new Error("Hardcover did not return the entry.");
  }
  return userBookId;
}

export async function updateEntryStatus(
  graphql: Graphql,
  userBookId: number,
  statusId: number,
): Promise<void> {
  const data = await graphql<Record<string, UserBookEcho | null>>(
    UPDATE_USER_BOOK_STATUS_MUTATION,
    {
      id: userBookId,
      object: { status_id: statusId },
    },
  );
  const payload = data.update_user_book ?? null;
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not update the status: ${error}`);
  if (numberOrNull(payload?.id) !== userBookId) {
    throw new Error("Hardcover did not save the status.");
  }
}

/**
 * The clearing half of the write-then-clear policy (exoshelf-8sfi.4): the
 * server dates a read when a status write lands, so the dates are nulled
 * right after and the echo must come back fully undated. A date that stays
 * anyway fails loudly instead of becoming invented history.
 */
export async function clearReadDates(graphql: Graphql, readId: number): Promise<void> {
  const data = await graphql<Record<string, ReadEcho | null>>(UPDATE_USER_BOOK_READ_MUTATION, {
    id: readId,
    object: { started_at: null, finished_at: null },
  });
  const payload = data.update_user_book_read ?? null;
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not clear the reading date: ${error}`);
  const read = payload?.user_book_read ?? null;
  if (read === null || read.started_at !== null || read.finished_at !== null) {
    throw new Error("Hardcover kept a reading date ExoShelf could not clear.");
  }
}

function assertUndated(payload: ReadEcho | null): void {
  const read = payload?.user_book_read ?? null;
  if (read === null) return;
  const dated =
    (read.started_at !== null && read.started_at !== undefined) ||
    (read.finished_at !== null && read.finished_at !== undefined);
  if (dated) {
    throw new Error(
      "Hardcover attached a date to the reading session; the position was not saved.",
    );
  }
}
