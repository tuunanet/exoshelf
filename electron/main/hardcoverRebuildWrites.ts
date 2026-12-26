import {
  INSERT_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_READ_MUTATION,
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
