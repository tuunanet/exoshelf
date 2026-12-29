import { firstMe, numberOrNull } from "./hardcoverFacts";
import {
  HARDCOVER_PROVIDER,
  INSERT_PROGRESS_USER_BOOK_MUTATION,
  READER_PROGRESS_QUERY,
  READING_STATUS_ID,
  READ_STATUS_ID,
  UPDATE_USER_BOOK_STATUS_MUTATION,
} from "./hardcoverConstants";
import {
  isAudiobook,
  mutationError,
  statusIdOf,
  statusLabelOf,
  type Me,
  type ReadState,
  type StoredMatchState,
  type UserBookRow,
} from "./hardcoverProgressRows";
import {
  markRemovedOnSite,
  statusWriteAllowed,
  suppressedPush,
  type BookState,
} from "./hardcoverProgressSupport";
import { PositionEchoError, writePosition } from "./hardcoverReadEcho";
import { findEdition, pageForPercent } from "../shared/hardcoverPosition";
import type { HardcoverFacts } from "../shared/hardcoverMatch";
import { progressStatusLabel } from "../shared/hardcoverStatus";

const LATEST_READ_PROGRESS_QUERY = `query ReaderProgress($bookId: Int!) {
  me {
    user_books(where: { book_id: { _eq: $bookId } }, limit: 1) {
      id
      edition_id
      rating
      user_book_status { status slug }
      user_book_reads(order_by: { id: desc }, limit: 1) {
        id
        progress
        progress_pages
        edition_id
        started_at
        edition { id pages edition_format reading_format_id audio_seconds }
      }
    }
  }
}`;

export interface ProgressReadDeps {
  graphql: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  now: () => number;
}

/**
 * The remote read-state side of the progress sync (exoshelf-8sfi.1): loading
 * the reader's library entry, pushing status and position, and holding a
 * book that was removed on site. `guard` is the identity epoch check; it
 * throws before every remote write when the verified account changes
 * mid-flight, so a send for one account can never land in another's.
 */
export class ProgressReadState {
  constructor(private readonly deps: ProgressReadDeps) {}

  async ensureReadState(
    facts: HardcoverFacts,
    state: BookState,
    includeFinished = false,
  ): Promise<ReadState> {
    if (state.readState !== null) return state.readState;
    const row = await this.readProgress(facts.hardcoverBookId, includeFinished);
    const read = row?.user_book_reads?.[0] ?? null;
    const editionId =
      numberOrNull(read?.edition_id) ?? numberOrNull(row?.edition_id) ?? facts.edition?.id ?? null;
    const readEdition = read?.edition ?? null;
    const pages = isAudiobook(readEdition)
      ? null
      : (numberOrNull(readEdition?.pages) ??
        findEdition(facts, editionId)?.pages ??
        facts.edition?.pages ??
        null);
    const readState: ReadState = {
      readId: numberOrNull(read?.id),
      userBookId: numberOrNull(row?.id),
      statusLabel: statusLabelOf(row),
      editionId,
      pages,
      startedAt: typeof read?.started_at === "string" ? read.started_at : null,
    };
    state.readState = readState;
    return readState;
  }

  async reloadReadState(
    facts: HardcoverFacts,
    state: BookState,
    includeFinished = false,
  ): Promise<ReadState> {
    state.readState = null;
    return this.ensureReadState(facts, state, includeFinished);
  }

  async push(
    bookUid: string,
    facts: HardcoverFacts,
    percent: number,
    finished: boolean,
    readState: ReadState,
    state: BookState,
    readStateWasCached: boolean,
    rememberedUserBookId: number | null,
    guard: () => void,
  ): Promise<{ page: number | null; suppressed: boolean }> {
    const bookId = facts.hardcoverBookId;
    let userBookId = readState.userBookId;
    let statusLabel = readState.statusLabel;
    let statusChanged = false;

    const writePlanned = userBookId === null || statusWriteAllowed(finished, statusLabel);
    if (writePlanned && readStateWasCached) {
      const reloaded = await this.reloadReadState(facts, state).catch(() => null);
      if (reloaded !== null) {
        if (
          await this.holdIfRemovedOnSite(
            bookUid,
            bookId,
            state,
            reloaded,
            rememberedUserBookId,
            guard,
          )
        ) {
          return suppressedPush();
        }
        readState = reloaded;
        userBookId = readState.userBookId;
        statusLabel = readState.statusLabel;
      }
    }

    if (userBookId === null) {
      const editionId = readState.editionId ?? facts.edition?.id ?? null;
      const object: Record<string, unknown> = {
        book_id: bookId,
        status_id: finished ? READ_STATUS_ID : READING_STATUS_ID,
      };
      if (editionId !== null) object.edition_id = editionId;
      guard();
      const data = await this.deps.graphql<Record<string, unknown>>(
        INSERT_PROGRESS_USER_BOOK_MUTATION,
        { object },
      );
      const payload = data.insert_user_book;
      const error = mutationError(payload);
      if (error !== null) throw new Error(`Hardcover could not add this book: ${error}`);
      userBookId = numberOrNull((payload as { id?: unknown } | null)?.id);
      if (userBookId === null) throw new Error("Hardcover did not return the library entry id.");
      readState.userBookId = userBookId;
      statusLabel = progressStatusLabel(finished);
      readState.statusLabel = statusLabel;
      statusChanged = true;
    } else {
      const target = finished ? READ_STATUS_ID : READING_STATUS_ID;
      const allowed = statusWriteAllowed(finished, statusLabel);
      if (allowed && statusIdOf(statusLabel) !== target) {
        const object: Record<string, unknown> = { status_id: target };
        if (readState.editionId !== null) object.edition_id = readState.editionId;
        guard();
        const data = await this.deps.graphql<Record<string, unknown>>(
          UPDATE_USER_BOOK_STATUS_MUTATION,
          { id: userBookId, object },
        );
        const error = mutationError(data.update_user_book);
        if (error !== null) throw new Error(`Hardcover could not update the status: ${error}`);
        statusLabel = progressStatusLabel(finished);
        readState.statusLabel = statusLabel;
        statusChanged = true;
      }
    }

    if (statusChanged) {
      guard();
      readState = await this.reloadReadState(facts, state);
    }

    if (finished && userBookId !== null && readState.readId === null) {
      readState = await this.reloadReadState(facts, state, true);
      userBookId = readState.userBookId ?? userBookId;
    }

    const statusCompletedRead = finished && statusChanged;
    let page = pageForPercent(percent, readState.pages, finished);
    if (page !== null && !statusCompletedRead) {
      try {
        guard();
        await writePosition(
          this.deps.graphql,
          this.deps.now,
          userBookId,
          readState,
          page,
          finished,
        );
      } catch (error) {
        if (!(error instanceof PositionEchoError)) throw error;
        console.warn("[hardcover] read echo mismatch; read state may be stale, retrying once");
        guard();
        readState = await this.reloadReadState(facts, state);
        if (
          await this.holdIfRemovedOnSite(
            bookUid,
            bookId,
            state,
            readState,
            rememberedUserBookId,
            guard,
          )
        ) {
          return suppressedPush();
        }
        statusLabel = readState.statusLabel;
        if (readState.userBookId !== null) userBookId = readState.userBookId;
        page = pageForPercent(percent, readState.pages, finished);
        if (page === null) throw error;
        guard();
        await writePosition(
          this.deps.graphql,
          this.deps.now,
          userBookId,
          readState,
          page,
          finished,
        );
      }
    }

    guard();
    await this.deps.sidecar.call("set_provider_match_user_book", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
      hardcoverBookId: bookId,
      status: statusLabel,
      userBookId,
      ...(page !== null ? { progressPages: page } : {}),
      ...(readState.editionId !== null ? { editionId: readState.editionId } : {}),
    });
    return { page, suppressed: false };
  }

  async holdIfRemovedOnSite(
    bookUid: string,
    hardcoverBookId: number,
    state: BookState,
    readState: ReadState,
    rememberedUserBookId: number | null,
    guard: () => void,
  ): Promise<boolean> {
    if (readState.userBookId !== null || rememberedUserBookId === null) return false;
    guard();
    await markRemovedOnSite(this.deps.sidecar, bookUid, hardcoverBookId);
    state.readState = null;
    return true;
  }

  async readProgress(bookId: number, includeFinished = false): Promise<UserBookRow | null> {
    const query = includeFinished ? LATEST_READ_PROGRESS_QUERY : READER_PROGRESS_QUERY;
    const data = await this.deps.graphql<{ me?: Me | Me[] | null }>(query, { bookId });
    const me = firstMe(data);
    return me?.user_books?.[0] ?? null;
  }

  async storedState(bookUid: string): Promise<StoredMatchState> {
    const state = (await this.deps.sidecar.call("get_provider_match_state", {
      bookUid,
      provider: HARDCOVER_PROVIDER,
    })) as Partial<StoredMatchState> | null;
    return { match: state?.match ?? null, userBook: state?.userBook ?? null };
  }
}
