import { describe, expect, it } from "vite-plus/test";

import {
  REBUILD_DESTINATION_BATCH_SIZE,
  REBUILD_DESTINATION_QUERY,
  buildRebuildDestinationsQuery,
} from "../../../electron/main/hardcoverConstants";
import { validateOperationDocument } from "../../../tests/support/hardcover/graphqlContract";
import { HARDCOVER_SCHEMA_CONTRACT } from "../../../tests/support/hardcover/schemaContract";

const FIELDS =
  "id book_id edition_id rating user_book_status { status slug } user_book_reads(order_by: { id: desc }) { id progress progress_pages edition_id started_at finished_at }";

describe("batched destination document", () => {
  it("pins the batch size the ticket asks for", () => {
    expect(REBUILD_DESTINATION_BATCH_SIZE).toBe(25);
  });

  it("builds one aliased lookup per book under a single me", () => {
    expect(buildRebuildDestinationsQuery(2)).toBe(
      `query RebuildDestinations($b0: Int!, $b1: Int!) { me { ` +
        `b0: user_books(where: { book_id: { _eq: $b0 } }) { ${FIELDS} } ` +
        `b1: user_books(where: { book_id: { _eq: $b1 } }) { ${FIELDS} } } }`,
    );
  });

  it("keeps the per-book query byte-identical for the apply path", () => {
    expect(REBUILD_DESTINATION_QUERY).toBe(
      `query RebuildDestination($bookId: Int!) { me { ` +
        `user_books(where: { book_id: { _eq: $bookId } }) { ${FIELDS} } } }`,
    );
  });

  it("selects the same fields per alias as the per-book query", () => {
    const batched = buildRebuildDestinationsQuery(25);
    const aliasCount = batched.match(/user_books\(where:/g)?.length ?? 0;
    expect(aliasCount).toBe(25);
    expect(batched.split(` ${FIELDS} }`).length - 1).toBe(25);
  });

  it("validates an aliased document against the public schema snapshot", () => {
    expect(() =>
      validateOperationDocument(buildRebuildDestinationsQuery(3), HARDCOVER_SCHEMA_CONTRACT),
    ).not.toThrow();
    expect(() =>
      validateOperationDocument(
        "query Bad { me { b0: notAField { id } } }",
        HARDCOVER_SCHEMA_CONTRACT,
      ),
    ).toThrow(/unknown field query\.me\.notAField/);
  });
});
