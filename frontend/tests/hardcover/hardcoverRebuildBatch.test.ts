import { describe, expect, it } from "vite-plus/test";

import { HardcoverRequestError } from "../../../electron/main/hardcoverAuth";
import {
  REBUILD_DESTINATION_BATCH_SIZE,
  REBUILD_DESTINATION_QUERY,
  buildRebuildDestinationsQuery,
} from "../../../electron/main/hardcoverConstants";
import { HardcoverRebuildBatchReader } from "../../../electron/main/hardcoverRebuildBatch";
import { validateOperationDocument } from "../../../tests/support/hardcover/graphqlContract";
import { HARDCOVER_SCHEMA_CONTRACT } from "../../../tests/support/hardcover/schemaContract";

const FIELDS =
  "id book_id edition_id rating user_book_status { status slug } user_book_reads(order_by: { id: desc }) { id progress progress_pages edition_id started_at finished_at }";

function batchHarness(
  respond: (
    call: number,
    variables: Record<string, unknown>,
  ) => { data?: unknown; errors?: Array<{ message?: unknown; path?: unknown }> },
) {
  const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const reader = new HardcoverRebuildBatchReader({
    graphqlPartial: async (query: string, variables?: Record<string, unknown>) => {
      const record = { query, variables: variables ?? {} };
      calls.push(record);
      return respond(calls.length, record.variables) as never;
    },
  });
  return { reader, calls };
}

function aliasEntries(
  variables: Record<string, unknown>,
  row: (bookId: number) => unknown = (bookId) => [entryRow(bookId, 5000 + bookId)],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(variables).map((alias) => [alias, row(Number(variables[alias]))]),
  );
}

const entryRow = (bookId: number, id: number) => ({
  id,
  book_id: bookId,
  edition_id: 11,
  rating: 4.5,
  user_book_status: { status: "Currently Reading", slug: "reading" },
  user_book_reads: [
    {
      id: 7001,
      progress: 0,
      progress_pages: 0,
      edition_id: 11,
      started_at: null,
      finished_at: null,
    },
  ],
});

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

describe("HardcoverRebuildBatchReader", () => {
  it("maps every alias back to its book with the per-book fields", async () => {
    const { reader, calls } = batchHarness((_call, variables) => ({
      data: {
        me: [
          {
            b0: [entryRow(101, 5001)],
            b1: [entryRow(Number(variables.b1), 5002)],
          },
        ],
      },
    }));

    const results = await reader.readDestinations([101, 202]);

    expect(calls).toEqual([
      {
        query: buildRebuildDestinationsQuery(2),
        variables: { b0: 101, b1: 202 },
      },
    ]);
    expect(results.get(101)).toEqual({
      ok: true,
      entries: [
        {
          bookId: 101,
          id: 5001,
          status: "Currently Reading",
          rating: 4.5,
          editionId: 11,
          reads: [
            {
              id: 7001,
              progress: 0,
              progressPages: 0,
              editionId: 11,
              startedAt: null,
              finishedAt: null,
            },
          ],
        },
      ],
    });
    expect(results.get(202)).toMatchObject({ ok: true, entries: [{ bookId: 202, id: 5002 }] });
  });

  it("splits the book list into requests of at most 25 aliases", async () => {
    const bookIds = Array.from({ length: 26 }, (_, index) => 1000 + index);
    const { reader, calls } = batchHarness((_call, variables) => ({
      data: { me: [aliasEntries(variables)] },
    }));

    const results = await reader.readDestinations(bookIds);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toBe(buildRebuildDestinationsQuery(REBUILD_DESTINATION_BATCH_SIZE));
    expect(calls[1]?.query).toBe(buildRebuildDestinationsQuery(1));
    expect(calls[0]?.variables.b0).toBe(1000);
    expect(calls[0]?.variables.b24).toBe(1024);
    expect(calls[1]?.variables.b0).toBe(1025);
    expect(results.size).toBe(26);
    for (const bookId of bookIds) {
      expect(results.get(bookId)).toMatchObject({ ok: true, entries: [{ bookId }] });
    }
  });

  it("isolates a per-alias error to its book", async () => {
    const { reader } = batchHarness(() => ({
      data: { me: [{ b0: [entryRow(101, 5001)], b1: null }] },
      errors: [{ message: "resolver blew up", path: ["me", "b1"] }],
    }));

    const results = await reader.readDestinations([101, 202]);

    expect(results.get(101)).toMatchObject({ ok: true, entries: [{ bookId: 101 }] });
    const failed = results.get(202);
    expect(failed?.ok).toBe(false);
    expect((failed as { error: Error }).error.message).toContain("resolver blew up");
  });

  it("treats a missing alias as a failed lookup, never as absence", async () => {
    const { reader } = batchHarness(() => ({
      data: { me: [{ b0: [entryRow(101, 5001)] }] },
    }));

    const results = await reader.readDestinations([101, 202]);

    expect(results.get(101)).toMatchObject({ ok: true });
    expect(results.get(202)?.ok).toBe(false);
  });

  it("keeps a confirmed empty list distinct from a failed lookup", async () => {
    const { reader } = batchHarness(() => ({
      data: { me: [{ b0: [], b1: "not a list", b2: [entryRow(303, 5003)] }] },
    }));

    const results = await reader.readDestinations([101, 202, 303]);

    expect(results.get(101)).toEqual({ ok: true, entries: [] });
    expect(results.get(202)?.ok).toBe(false);
    expect(results.get(303)).toMatchObject({ ok: true, entries: [{ bookId: 303 }] });
  });

  it("fails a book closed when a row is bound to another book", async () => {
    const { reader } = batchHarness(() => ({
      data: {
        me: [
          {
            b0: [entryRow(999, 5001)],
            b1: [entryRow(202, 5002)],
          },
        ],
      },
    }));

    const results = await reader.readDestinations([101, 202]);

    expect(results.get(101)?.ok).toBe(false);
    expect(results.get(202)).toMatchObject({ ok: true, entries: [{ bookId: 202 }] });
  });

  it("fails every alias closed when the response has no me", async () => {
    const { reader } = batchHarness(() => ({ data: {} }));

    const results = await reader.readDestinations([101, 202]);

    expect(results.get(101)?.ok).toBe(false);
    expect(results.get(202)?.ok).toBe(false);
  });

  it("fails a whole-request error closed and still requests the remaining books", async () => {
    const rateLimit = new HardcoverRequestError(429, 60_000);
    const { reader, calls } = batchHarness((call) => {
      if (call === 1) throw rateLimit;
      return { data: { me: [aliasEntries({ b0: 1025 })] } };
    });
    const bookIds = Array.from({ length: 26 }, (_, index) => 1000 + index);

    const results = await reader.readDestinations(bookIds);

    expect(calls).toHaveLength(2);
    for (const bookId of bookIds.slice(0, 25)) {
      const failed = results.get(bookId);
      expect(failed?.ok).toBe(false);
      expect((failed as { error: unknown }).error).toBe(rateLimit);
    }
    expect(rateLimit.status).toBe(429);
    expect(rateLimit.retryAfterMs).toBe(60_000);
    expect(results.get(1025)).toMatchObject({ ok: true, entries: [{ bookId: 1025 }] });
  });

  it("never rejects and skips invalid ids without requesting them", async () => {
    const { reader, calls } = batchHarness(() => ({ data: { me: [aliasEntries({ b0: 101 })] } }));

    const results = await reader.readDestinations([0, -5, 101, 2.5]);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables).toEqual({ b0: 101 });
    expect(results.get(0)?.ok).toBe(false);
    expect(results.get(-5)?.ok).toBe(false);
    expect(results.get(2.5)?.ok).toBe(false);
    expect(results.get(101)).toMatchObject({ ok: true });
  });
});
