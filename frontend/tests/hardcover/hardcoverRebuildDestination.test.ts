import { describe, expect, it, vi } from "vitest";

import { HardcoverRebuildDestination } from "../../../electron/main/hardcoverRebuildDestination";

function harness(payload: unknown) {
  const graphql = vi.fn(
    async (_query: string, _variables?: Record<string, unknown>): Promise<unknown> => payload,
  );
  const reader = new HardcoverRebuildDestination({
    graphql: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
      await graphql(query, variables);
      return payload as T;
    },
  });
  return { reader, graphql };
}

describe("HardcoverRebuildDestination", () => {
  it("reads every entry and preserves blank, zero, and date fields", async () => {
    const { reader, graphql } = harness({
      me: [
        {
          user_books: [
            {
              id: 5001,
              book_id: 101,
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
            },
            {
              id: 5002,
              book_id: 101,
              edition_id: null,
              rating: null,
              user_book_status: null,
              user_book_reads: [],
            },
          ],
        },
      ],
    });

    const entries = await reader.readDestination(101);

    expect(entries).toEqual([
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
      {
        bookId: 101,
        id: 5002,
        status: null,
        rating: null,
        editionId: null,
        reads: [],
      },
    ]);
    expect(graphql).toHaveBeenCalledWith(expect.stringMatching(/^query RebuildDestination/), {
      bookId: 101,
    });
    expect(graphql.mock.calls[0]?.[0]).not.toMatch(/^mutation/);
  });

  it("distinguishes confirmed empty from a malformed destination response", async () => {
    const empty = harness({ me: { user_books: [] } });
    await expect(empty.reader.readDestination(101)).resolves.toEqual([]);

    const malformed = harness({ me: null });
    await expect(malformed.reader.readDestination(101)).rejects.toThrow(/destination/i);
  });
});
