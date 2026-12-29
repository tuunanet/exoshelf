import {
  INSERT_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_READ_MUTATION,
} from "./hardcoverConstants";
import { numberOrNull } from "./hardcoverFacts";
import { isoDate, mutationError, type ReadState } from "./hardcoverProgressRows";

/** The read mutation reported no error but its echo does not carry the sent page back. */
export class PositionEchoError extends Error {
  constructor() {
    super("Hardcover did not save the position.");
    this.name = "PositionEchoError";
  }
}

interface ReadEcho {
  error?: unknown;
  user_book_read?: { id?: unknown; progress_pages?: unknown } | null;
}

/**
 * Send the page to the book's open read record, inserting one when the cached
 * state has none. Throws PositionEchoError when the mutation answers without
 * an error but its echo does not round-trip the sent page, the signature of a
 * stale cached read record that was finished or deleted on the site
 * (exoshelf-q46d.5).
 */
export async function writePosition(
  graphql: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>,
  now: () => number,
  userBookId: number,
  readState: ReadState,
  page: number,
  finished: boolean,
): Promise<void> {
  const object: Record<string, unknown> = { progress_pages: page };
  if (readState.editionId !== null) object.edition_id = readState.editionId;
  if (finished) object.finished_at = isoDate(now());
  if (readState.readId !== null) {
    const data = await graphql<Record<string, ReadEcho | null>>(UPDATE_USER_BOOK_READ_MUTATION, {
      id: readState.readId,
      object,
    });
    assertEcho(data.update_user_book_read, page);
    return;
  }
  const startedAt = readState.startedAt ?? (finished ? null : isoDate(now()));
  const userBookRead = startedAt === null ? { ...object } : { ...object, started_at: startedAt };
  const data = await graphql<Record<string, ReadEcho | null>>(INSERT_USER_BOOK_READ_MUTATION, {
    userBookId,
    userBookRead,
  });
  readState.readId = assertEcho(data.insert_user_book_read, page).id;
  readState.startedAt ??= startedAt;
}

/** Throw on a mutation error, and when the echo does not carry the sent page back. */
function assertEcho(payload: ReadEcho | null | undefined, page: number): { id: number | null } {
  const error = mutationError(payload);
  if (error !== null) throw new Error(`Hardcover could not save the position: ${error}`);
  const echo = payload?.user_book_read ?? null;
  if (numberOrNull(echo?.progress_pages) !== page) throw new PositionEchoError();
  return { id: numberOrNull(echo?.id) };
}
