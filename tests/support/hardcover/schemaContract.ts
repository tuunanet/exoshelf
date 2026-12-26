/**
 * Frozen subset of the public Hardcover schema used by the operation documents
 * in electron/main/hardcoverConstants.ts. Source:
 * https://github.com/hardcoverapp/hardcover-sdk/blob/main/api-snapshot/schema.graphql
 */
export interface ContractField {
  type?: string;
  args?: readonly string[];
}

export interface HardcoverSchemaContract {
  query: Record<string, ContractField>;
  mutation: Record<string, ContractField>;
  types: Record<string, { fields: Record<string, ContractField> }>;
}

const collectionArgs = ["distinct_on", "limit", "offset", "order_by", "where"] as const;

export const HARDCOVER_SCHEMA_CONTRACT: HardcoverSchemaContract = {
  query: {
    me: { type: "users", args: collectionArgs },
    books: { type: "books", args: collectionArgs },
    search: {
      type: "SearchOutput",
      args: [
        "fields",
        "filter_by",
        "page",
        "per_page",
        "query",
        "query_type",
        "sort",
        "typos",
        "weights",
      ],
    },
  },
  mutation: {
    insert_user_book: { type: "UserBookIdType", args: ["object"] },
    update_user_book: { type: "UserBookIdType", args: ["id", "object"] },
    insert_user_book_read: {
      type: "UserBookReadIdType",
      args: ["user_book_id", "user_book_read"],
    },
    update_user_book_read: { type: "UserBookReadIdType", args: ["id", "object"] },
  },
  types: {
    users: {
      fields: {
        id: {},
        username: {},
        onboarded: {},
        user_books: { type: "user_books", args: collectionArgs },
      },
    },
    user_books: {
      fields: {
        id: {},
        book_id: {},
        edition_id: {},
        rating: {},
        user_book_status: { type: "user_book_statuses" },
        user_book_reads: { type: "user_book_reads", args: collectionArgs },
      },
    },
    user_book_statuses: {
      fields: { status: {}, slug: {} },
    },
    user_book_reads: {
      fields: {
        id: {},
        progress: {},
        progress_pages: {},
        edition_id: {},
        started_at: {},
        finished_at: {},
        edition: { type: "editions" },
      },
    },
    editions: {
      fields: {
        id: {},
        edition_format: {},
        reading_format_id: {},
        audio_seconds: {},
        pages: {},
        release_year: {},
        release_date: {},
        isbn_10: {},
        isbn_13: {},
        subtitle: {},
        language: { type: "languages" },
        publisher: { type: "publishers" },
        users_read_count: {},
      },
    },
    languages: { fields: { code2: {}, language: {} } },
    publishers: { fields: { name: {} } },
    books: {
      fields: {
        id: {},
        title: {},
        subtitle: {},
        description: {},
        slug: {},
        release_year: {},
        release_date: {},
        rating: {},
        ratings_count: {},
        cached_tags: { args: ["path"] },
        cached_image: { args: ["path"] },
        image: { type: "images" },
        contributions: { type: "contributions", args: collectionArgs },
        book_series: { type: "book_series", args: collectionArgs },
        featured_book_series: { type: "book_series" },
        editions: { type: "editions", args: collectionArgs },
      },
    },
    images: { fields: { url: {} } },
    contributions: {
      fields: {
        contribution: {},
        author: { type: "authors" },
      },
    },
    authors: { fields: { name: {} } },
    book_series: {
      fields: {
        position: {},
        series: { type: "series" },
      },
    },
    series: { fields: { name: {} } },
    UserBookIdType: {
      fields: {
        error: {},
        id: {},
        user_book: { type: "user_books" },
      },
    },
    UserBookReadIdType: {
      fields: {
        error: {},
        id: {},
        user_book_read: { type: "user_book_reads" },
      },
    },
    SearchOutput: {
      fields: {
        error: {},
        ids: {},
        page: {},
        per_page: {},
        query: {},
        query_type: {},
        results: {},
      },
    },
  },
};
