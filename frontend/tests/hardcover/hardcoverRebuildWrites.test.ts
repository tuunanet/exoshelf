import { describe, expect, it } from "vite-plus/test";

import {
  clearReadDates,
  createEntry,
  fillReadPosition,
  insertUndatedRead,
  updateEntryStatus,
} from "../../../electron/main/hardcoverRebuildWrites";

type GraphqlCall = [string, Record<string, unknown> | undefined];

function graphqlWith(payload: Record<string, unknown>): {
  fn: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  calls: GraphqlCall[];
} {
  const calls: GraphqlCall[] = [];
  return {
    calls,
    fn: <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
      calls.push([query, variables]);
      return Promise.resolve(payload as T);
    },
  };
}

describe("hardcoverRebuildWrites", () => {
  it("inserts one read with an empty DatesReadInput and never a date", async () => {
    const graphql = graphqlWith({
      insert_user_book_read: { error: null, id: 7100, user_book_read: { id: 7100 } },
    });

    const readId = await insertUndatedRead(graphql.fn, 5001);

    expect(readId).toBe(7100);
    expect(graphql.calls).toHaveLength(1);
    const [query, variables] = graphql.calls[0]!;
    expect(query).toContain("insert_user_book_read");
    expect(variables).toEqual({ userBookId: 5001, userBookRead: {} });
    expect(JSON.stringify(variables)).not.toMatch(/started_at|finished_at|progress/);
  });

  it("writes only the page count onto the read", async () => {
    const graphql = graphqlWith({
      update_user_book_read: {
        error: null,
        id: 7001,
        user_book_read: { id: 7001, progress_pages: 240, finished_at: null },
      },
    });

    await fillReadPosition(graphql.fn, 7001, 240);

    const [query, variables] = graphql.calls[0]!;
    expect(query).toContain("update_user_book_read");
    expect(variables).toEqual({ id: 7001, object: { progress_pages: 240 } });
    expect(JSON.stringify(variables)).not.toMatch(/started_at|finished_at/);
  });

  it("fails closed on mutation errors, silent non-writes, and undated echoes", async () => {
    await expect(
      insertUndatedRead(
        graphqlWith({ insert_user_book_read: { error: "nope", id: null, user_book_read: null } })
          .fn,
        5001,
      ),
    ).rejects.toThrow(/nope/);

    await expect(
      insertUndatedRead(
        graphqlWith({ insert_user_book_read: { error: null, id: null, user_book_read: null } }).fn,
        5001,
      ),
    ).rejects.toThrow(/reading session/);

    await expect(
      fillReadPosition(
        graphqlWith({
          update_user_book_read: {
            error: null,
            id: 7001,
            user_book_read: { id: 7001, progress_pages: 12, finished_at: null },
          },
        }).fn,
        7001,
        240,
      ),
    ).rejects.toThrow(/did not save/);
  });

  it("refuses a read echo that carries a date instead of fabricating history", async () => {
    await expect(
      insertUndatedRead(
        graphqlWith({
          insert_user_book_read: {
            error: null,
            id: 7100,
            user_book_read: { id: 7100, progress_pages: null, finished_at: "2026-12-26" },
          },
        }).fn,
        5001,
      ),
    ).rejects.toThrow(/date/);

    await expect(
      insertUndatedRead(
        graphqlWith({
          insert_user_book_read: {
            error: null,
            id: 7100,
            user_book_read: {
              id: 7100,
              progress_pages: null,
              started_at: "2026-12-26",
              finished_at: null,
            },
          },
        }).fn,
        5001,
      ),
    ).rejects.toThrow(/date/);

    await expect(
      fillReadPosition(
        graphqlWith({
          update_user_book_read: {
            error: null,
            id: 7001,
            user_book_read: {
              id: 7001,
              progress_pages: 240,
              started_at: "2026-12-26",
              finished_at: null,
            },
          },
        }).fn,
        7001,
        240,
      ),
    ).rejects.toThrow(/date/);
  });
});

describe("hardcoverRebuildWrites entry and status recovery", () => {
  it("creates one entry with the approved status and matched edition", async () => {
    const graphql = graphqlWith({
      insert_user_book: { error: null, id: 5201, user_book: null },
    });

    const userBookId = await createEntry(graphql.fn, {
      bookId: 101,
      statusId: 2,
      editionId: 11,
    });

    expect(userBookId).toBe(5201);
    expect(graphql.calls).toHaveLength(1);
    const [query, variables] = graphql.calls[0]!;
    expect(query).toContain("insert_user_book");
    expect(variables).toEqual({
      object: { book_id: 101, status_id: 2, edition_id: 11 },
    });
  });

  it("omits the edition when no matched edition is known and fails closed", async () => {
    const graphql = graphqlWith({
      insert_user_book: { error: null, id: 5202, user_book: null },
    });

    await createEntry(graphql.fn, { bookId: 101, statusId: 1, editionId: null });

    expect(graphql.calls[0]?.[1]).toEqual({ object: { book_id: 101, status_id: 1 } });

    await expect(
      createEntry(graphqlWith({ insert_user_book: { error: "book not found", id: null } }).fn, {
        bookId: 999,
        statusId: 2,
        editionId: null,
      }),
    ).rejects.toThrow(/book not found/);

    await expect(
      createEntry(graphqlWith({ insert_user_book: { error: null, id: null } }).fn, {
        bookId: 101,
        statusId: 2,
        editionId: null,
      }),
    ).rejects.toThrow(/entry/);
  });

  it("writes only the approved status onto the entry", async () => {
    const graphql = graphqlWith({
      update_user_book: { error: null, id: 5001, user_book: null },
    });

    await updateEntryStatus(graphql.fn, 5001, 3);

    const [query, variables] = graphql.calls[0]!;
    expect(query).toContain("update_user_book");
    expect(variables).toEqual({ id: 5001, object: { status_id: 3 } });

    await expect(
      updateEntryStatus(graphqlWith({ update_user_book: { error: "nope", id: null } }).fn, 5001, 3),
    ).rejects.toThrow(/nope/);
    await expect(
      updateEntryStatus(graphqlWith({ update_user_book: { error: null, id: 4999 } }).fn, 5001, 3),
    ).rejects.toThrow(/status/);
  });

  it("clears the server-added reading dates and demands an undated echo", async () => {
    const graphql = graphqlWith({
      update_user_book_read: {
        error: null,
        id: 7100,
        user_book_read: { id: 7100, started_at: null, finished_at: null },
      },
    });

    await clearReadDates(graphql.fn, 7100);

    const [query, variables] = graphql.calls[0]!;
    expect(query).toContain("update_user_book_read");
    expect(variables).toEqual({
      id: 7100,
      object: { started_at: null, finished_at: null },
    });
  });

  it("fails when the clear leaves a date behind instead of hiding it", async () => {
    await expect(
      clearReadDates(
        graphqlWith({
          update_user_book_read: {
            error: null,
            id: 7100,
            user_book_read: { id: 7100, started_at: null, finished_at: "2026-12-26" },
          },
        }).fn,
        7100,
      ),
    ).rejects.toThrow(/date/);

    await expect(
      clearReadDates(
        graphqlWith({
          update_user_book_read: {
            error: null,
            id: 7100,
            user_book_read: { id: 7100 },
          },
        }).fn,
        7100,
      ),
    ).rejects.toThrow(/date/);

    await expect(
      clearReadDates(graphqlWith({ update_user_book_read: { error: "nope", id: null } }).fn, 7100),
    ).rejects.toThrow(/nope/);
  });
});
