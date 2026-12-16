import { describe, expect, it } from "vite-plus/test";

import {
  BOOKS_BY_IDS_QUERY,
  BOOK_BY_ID_QUERY,
  HARDCOVER_COMPARE_QUERY,
  INSERT_PROGRESS_USER_BOOK_MUTATION,
  INSERT_RATED_USER_BOOK_MUTATION,
  INSERT_STATUS_USER_BOOK_MUTATION,
  INSERT_USER_BOOK_READ_MUTATION,
  ISBN_BOOKS_QUERY,
  ME_QUERY,
  READER_PROGRESS_QUERY,
  READER_USER_BOOK_QUERY,
  SEARCH_IDS_QUERY,
  SLUG_BOOKS_QUERY,
  UPDATE_USER_BOOK_READ_MUTATION,
  UPDATE_USER_BOOK_RATING_MUTATION,
  UPDATE_USER_BOOK_STATUS_MUTATION,
} from "../../../electron/main/hardcoverConstants";
import { validateOperationDocument } from "../../../tests/support/hardcover/graphqlContract";
import { HARDCOVER_SCHEMA_CONTRACT } from "../../../tests/support/hardcover/schemaContract";

const documents: Array<[string, string]> = [
  ["ME_QUERY", ME_QUERY],
  ["BOOK_BY_ID_QUERY", BOOK_BY_ID_QUERY],
  ["BOOKS_BY_IDS_QUERY", BOOKS_BY_IDS_QUERY],
  ["ISBN_BOOKS_QUERY", ISBN_BOOKS_QUERY],
  ["SLUG_BOOKS_QUERY", SLUG_BOOKS_QUERY],
  ["SEARCH_IDS_QUERY", SEARCH_IDS_QUERY],
  ["HARDCOVER_COMPARE_QUERY", HARDCOVER_COMPARE_QUERY],
  ["READER_USER_BOOK_QUERY", READER_USER_BOOK_QUERY],
  ["READER_PROGRESS_QUERY", READER_PROGRESS_QUERY],
  ["INSERT_PROGRESS_USER_BOOK_MUTATION", INSERT_PROGRESS_USER_BOOK_MUTATION],
  ["UPDATE_USER_BOOK_STATUS_MUTATION", UPDATE_USER_BOOK_STATUS_MUTATION],
  ["INSERT_STATUS_USER_BOOK_MUTATION", INSERT_STATUS_USER_BOOK_MUTATION],
  ["INSERT_USER_BOOK_READ_MUTATION", INSERT_USER_BOOK_READ_MUTATION],
  ["UPDATE_USER_BOOK_READ_MUTATION", UPDATE_USER_BOOK_READ_MUTATION],
  ["INSERT_RATED_USER_BOOK_MUTATION", INSERT_RATED_USER_BOOK_MUTATION],
  ["UPDATE_USER_BOOK_RATING_MUTATION", UPDATE_USER_BOOK_RATING_MUTATION],
];

describe("Hardcover schema contract", () => {
  it.each(documents)("validates %s against the public schema snapshot", (_name, document) => {
    expect(() => validateOperationDocument(document, HARDCOVER_SCHEMA_CONTRACT)).not.toThrow();
  });

  it("rejects a field outside the snapshot", () => {
    expect(() =>
      validateOperationDocument("query Bad { books { id notAField } }", HARDCOVER_SCHEMA_CONTRACT),
    ).toThrow(/unknown field query\.books\.notAField/);
  });
});
