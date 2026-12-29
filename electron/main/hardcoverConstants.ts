import type { HardcoverEndpoints } from "./hardcoverTypes";

/**
 * The registered Hardcover public client id. It is public and safe to commit;
 * there is no client secret. Tests inject a fake id through the adapter's
 * clientId seam. A build without a configured id refuses sign-in with a clear
 * error instead of starting a broken flow.
 */
export const HARDCOVER_CLIENT_ID = "21cd0c12-265c-40fe-9ab8-cb85a6b2a8dc";

/** The path registered for the loopback redirect; the port is random. */
export const HARDCOVER_REDIRECT_PATH = "/hardcover/callback";

export const HARDCOVER_ENDPOINTS: HardcoverEndpoints = {
  authorizeUrl: "https://hardcover.app/oauth2/authorize",
  tokenUrl: "https://api.hardcover.app/oauth2/token",
  graphqlUrl: "https://api.hardcover.app/v1/graphql",
  issuer: "https://api.hardcover.app",
};

/** Requested once for the whole integration; no review, list, or email access. */
export const HARDCOVER_SCOPES = "read:catalog read:library write:library read:me:content";

/**
 * The identity query. `id` is the stable numeric account id the identity
 * check verifies against (pinned SDK schema snapshot: `me` returns `users`,
 * `users.id` is `Int!`); `username` is display data and never decides
 * continuity (exoshelf-8sfi.1).
 */
export const ME_QUERY = "query { me { id username onboarded } }";
export const REBUILD_IDENTITY_QUERY = "query RebuildIdentity { me { id username onboarded } }";

export const REFRESH_SKEW_MS = 30_000;
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
export const PROBE_INTERVAL_MS = 60_000;
export const MAX_ERROR_LENGTH = 500;

/** The provider name every match, link, and event uses. */
export const HARDCOVER_PROVIDER = "hardcover";

/** A "nothing found" answer stays quiet for 30 days; failures are never cached. */
export const MATCH_MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Suggestions the renderer offers from one lookup. */
export const MATCH_SUGGESTION_LIMIT = 5;

/** Search ids fetched per manual or automatic search (one rate-limit unit). */
export const MATCH_SEARCH_PAGE_SIZE = 10;

/** Refused before any network: the pasted URL is not a Hardcover book link. */
export const BAD_LINK_MESSAGE = "That doesn't look like a Hardcover link.";

/** A well-formed link whose book no longer exists. */
export const NO_BOOK_AT_LINK_MESSAGE = "No book was found at that Hardcover link.";

/** The status a rating-only insert starts in. */
export const WANT_TO_READ_STATUS_ID = 1;
export const WANT_TO_READ_LABEL = "Want to Read";

/** Progress pushes move an entry to Currently Reading, a finish to Read. */
export const READING_STATUS_ID = 2;
export const READ_STATUS_ID = 3;
export const PAUSED_STATUS_ID = 4;
export const DROPPED_STATUS_ID = 5;
export const READING_LABEL = "Currently Reading";
export const READ_LABEL = "Read";
export const PAUSED_LABEL = "Paused";
export const DROPPED_LABEL = "Did Not Finish";

/** The statuses the reader can set deliberately, keyed by stored slug. */
export const STATUS_ID_BY_SLUG: Record<string, number> = {
  want_to_read: WANT_TO_READ_STATUS_ID,
  reading: READING_STATUS_ID,
  read: READ_STATUS_ID,
  paused: PAUSED_STATUS_ID,
  dropped: DROPPED_STATUS_ID,
};

/** The label each status id carries in the cached library entry. */
export const STATUS_LABEL_BY_ID: Record<number, string> = {
  [WANT_TO_READ_STATUS_ID]: WANT_TO_READ_LABEL,
  [READING_STATUS_ID]: READING_LABEL,
  [READ_STATUS_ID]: READ_LABEL,
  [PAUSED_STATUS_ID]: PAUSED_LABEL,
  [DROPPED_STATUS_ID]: DROPPED_LABEL,
};

/** `editions.reading_format_id` value for audio editions. */
export const AUDIOBOOK_READING_FORMAT_ID = 2;

/**
 * The dedupe filter every catalog read applies (research §4): merged,
 * partial, and unhealthy records never reach matching. One top-level
 * `books` field costs one rate-limit unit; nested selections are free.
 */
const DEDUPE_WHERE =
  "canonical_id: { _is_null: true }, is_partial_book: { _eq: false }, book_status_id: { _eq: 1 }";

/** The book row shape every catalog read selects: facts plus the editions. */
const BOOK_FIELDS = `
    id
    title
    slug
    release_year
    rating
    ratings_count
    cached_tags
    image { url }
    cached_image(path: "url")
    contributions { contribution author { name } }
    book_series { position series { name } }
    featured_book_series { position series { name } }
    editions(order_by: { users_read_count: desc }) {
      id
      edition_format
      reading_format_id
      audio_seconds
      pages
      release_year
      isbn_10
      isbn_13
      users_read_count
      publisher { name }
    }
  `;

export const BOOK_BY_ID_QUERY = `query BookById($id: Int!) { books(where: { id: { _eq: $id }, ${DEDUPE_WHERE} }, limit: 1) { ${BOOK_FIELDS} } }`;

export const BOOKS_BY_IDS_QUERY = `query BooksByIds($ids: [Int]!) { books(where: { id: { _in: $ids }, ${DEDUPE_WHERE} }) { ${BOOK_FIELDS} } }`;

export const ISBN_BOOKS_QUERY = `query BooksByIsbn($isbn: String!) { books(where: { editions: { _or: [{ isbn_10: { _eq: $isbn } }, { isbn_13: { _eq: $isbn } }] }, ${DEDUPE_WHERE} }) { ${BOOK_FIELDS} } }`;

export const SLUG_BOOKS_QUERY = `query BooksBySlug($slug: String!) { books(where: { slug: { _eq: $slug }, ${DEDUPE_WHERE} }, limit: 1) { ${BOOK_FIELDS} } }`;

export const SEARCH_IDS_QUERY = `query SearchIds($q: String!, $limit: Int!, $page: Int!) { search(query: $q, query_type: "Book", per_page: $limit, page: $page) { ids } }`;

/** One comparison read: book-level fields plus every edition's curated fields. */
export const HARDCOVER_COMPARE_QUERY = `query HardcoverComparison($id: Int!) {
  books(where: { id: { _eq: $id }, ${DEDUPE_WHERE} }, limit: 1) {
    id
    title
    subtitle
    description
    release_date
    release_year
    cached_tags
    image { url }
    cached_image(path: "url")
    contributions { contribution author { name } }
    book_series { position series { name } }
    featured_book_series { position series { name } }
    editions {
      id
      edition_format
      reading_format_id
      audio_seconds
      pages
      release_year
      isbn_10
      isbn_13
      subtitle
      release_date
      language { code2 language }
      publisher { name }
    }
  }
}`;

export const READER_USER_BOOK_QUERY = `query ReaderUserBook($bookId: Int!) { me { user_books(where: { book_id: { _eq: $bookId } }, limit: 1) { id edition_id rating user_book_status { status slug } user_book_reads(where: { finished_at: { _is_null: true } }, order_by: { id: desc }, limit: 1) { id progress progress_pages edition_id started_at edition { id pages edition_format reading_format_id audio_seconds } } } } }`;

/** The entry fields both destination reads select; same fields per alias. */
const REBUILD_DESTINATION_FIELDS =
  "id book_id edition_id rating user_book_status { status slug } user_book_reads(order_by: { id: desc }) { id progress progress_pages edition_id started_at finished_at }";

export const REBUILD_DESTINATION_QUERY = `query RebuildDestination($bookId: Int!) { me { user_books(where: { book_id: { _eq: $bookId } }) { ${REBUILD_DESTINATION_FIELDS} } } }`;

/** Destination lookups batched per aliased request (exoshelf-8sfi.6.2). */
export const REBUILD_DESTINATION_BATCH_SIZE = 25;

/**
 * One request carries up to REBUILD_DESTINATION_BATCH_SIZE aliased lookups,
 * `b0`..`bN` under a single `me`; variables `b0`..`bN` hold the book ids.
 */
export function buildRebuildDestinationsQuery(count: number): string {
  const variables = Array.from({ length: count }, (_, index) => `$b${index}: Int!`).join(", ");
  const aliases = Array.from(
    { length: count },
    (_, index) =>
      `b${index}: user_books(where: { book_id: { _eq: $b${index} } }) { ${REBUILD_DESTINATION_FIELDS} }`,
  ).join(" ");
  return `query RebuildDestinations(${variables}) { me { ${aliases} } }`;
}

/** Read display read with the open read row, used by the section and progress sync. */
export const READER_PROGRESS_QUERY = `query ReaderProgress($bookId: Int!) {
  me {
    user_books(where: { book_id: { _eq: $bookId } }, limit: 1) {
      id
      edition_id
      rating
      user_book_status { status slug }
      user_book_reads(where: { finished_at: { _is_null: true } }, order_by: { id: desc }, limit: 1) {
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

export const READER_LATEST_READ_QUERY = `query ReaderLatestRead($bookId: Int!) {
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
        finished_at
        edition { id pages edition_format reading_format_id audio_seconds }
      }
    }
  }
}`;

export const INSERT_PROGRESS_USER_BOOK_MUTATION = `mutation InsertProgressUserBook($object: UserBookCreateInput!) {
  insert_user_book(object: $object) { error id }
}`;

export const UPDATE_USER_BOOK_STATUS_MUTATION = `mutation UpdateUserBookStatus($id: Int!, $object: UserBookUpdateInput!) {
  update_user_book(id: $id, object: $object) { error id }
}`;

export const INSERT_STATUS_USER_BOOK_MUTATION = `mutation InsertStatusUserBook($object: UserBookCreateInput!) {
  insert_user_book(object: $object) { error id }
}`;

export const INSERT_USER_BOOK_READ_MUTATION = `mutation InsertUserBookRead($userBookId: Int!, $userBookRead: DatesReadInput!) {
  insert_user_book_read(user_book_id: $userBookId, user_book_read: $userBookRead) {
    error
    id
    user_book_read { id progress_pages started_at finished_at }
  }
}`;

export const UPDATE_USER_BOOK_READ_MUTATION = `mutation UpdateUserBookRead($id: Int!, $object: DatesReadInput!) {
  update_user_book_read(id: $id, object: $object) {
    error
    id
    user_book_read { id progress_pages started_at finished_at }
  }
}`;

export const INSERT_RATED_USER_BOOK_MUTATION = `mutation InsertRatedUserBook($object: UserBookCreateInput!) {
  insert_user_book(object: $object) {
    error
    id
    user_book { rating user_book_status { status slug } }
  }
}`;

export const UPDATE_USER_BOOK_RATING_MUTATION = `mutation UpdateUserBookRating($id: Int!, $object: UserBookUpdateInput!) {
  update_user_book(id: $id, object: $object) {
    error
    id
    user_book { rating user_book_status { status slug } }
  }
}`;
