import { afterEach, describe, expect, it } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { UID_A, graphqlRequests, graphqlVariables, harness, type Harness } from "./matchingHarness";
import { BOOK_ID, Clock, baseOptions, makeSync, queue } from "./progressHarness";

const MATCH = {
  editionId: 101,
  coverPath: null,
  facts: {
    hardcoverBookId: 42,
    slug: "dune",
    title: "Dune",
    authors: ["Frank Herbert"],
    year: 1965,
    series: null,
    genres: [],
    rating: null,
    ratingsCount: null,
    edition: {
      id: 101,
      format: "Hardcover",
      pages: 416,
      publisher: "Ace",
      isbn13: null,
      isbn10: null,
      releaseYear: 2005,
    },
    editions: [],
  },
};

async function cachedUserBook(current: Harness): Promise<Record<string, unknown> | null> {
  const state = (await current.sidecar.call("get_provider_match_state", {
    bookUid: UID_A,
    provider: "hardcover",
  })) as { userBook: Record<string, unknown> | null };
  return state.userBook;
}

function cacheWrites(current: Harness): Array<Record<string, unknown> | undefined> {
  return current.sidecar.calls
    .filter((entry) => entry.method === "set_provider_match_user_book")
    .map((entry) => entry.params);
}

describe("HardcoverMatcher setStatus", () => {
  let current: Harness | null = null;
  let sync: HardcoverProgressSync | null = null;

  afterEach(async () => {
    sync?.stop();
    sync = null;
    await current?.server.close();
    current = null;
  });

  it("updates an existing entry in place with the chosen status", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: null, status: "Want to Read" }] },
    });

    const result = await current.matcher.setStatus({ bookUid: UID_A, status: "paused" });

    expect(result).toEqual({
      rating: null,
      status: "Paused",
      userBookId: 777,
      progress: null,
      progressPages: null,
      editionId: null,
    });
    expect(graphqlVariables(current, "UpdateUserBookStatus")).toEqual([
      { id: 777, object: { status_id: 4, edition_id: 101 } },
    ]);
    expect(graphqlRequests(current, "InsertStatusUserBook")).toEqual([]);
    expect(await cachedUserBook(current)).toMatchObject({ status: "Paused", userBookId: 777 });
  });

  it("inserts the entry with the chosen status on an unshelved match", async () => {
    current = await harness({ sidecar: { match: MATCH }, library: {} });

    const result = await current.matcher.setStatus({ bookUid: UID_A, status: "want_to_read" });

    expect(result).toEqual({ rating: null, status: "Want to Read", userBookId: 8100 });
    const objects = graphqlVariables(current, "InsertStatusUserBook").map(
      (variables) => variables?.object,
    );
    expect(objects).toEqual([{ book_id: 42, status_id: 1, edition_id: 101 }]);
    expect(graphqlRequests(current, "UpdateUserBookStatus")).toEqual([]);
    expect(await cachedUserBook(current)).toMatchObject({
      status: "Want to Read",
      userBookId: 8100,
    });
  });

  it("writes the status only: rating and position stay, no read rows change", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 4.5, status: "Currently Reading" }] },
      reads: { 42: { id: 900, progress_pages: 40, edition_id: 101 } },
    });

    const result = await current.matcher.setStatus({ bookUid: UID_A, status: "dropped" });

    expect(result).toEqual({
      rating: 4.5,
      status: "Did Not Finish",
      userBookId: 777,
      progress: null,
      progressPages: 40,
      editionId: 101,
    });
    expect(graphqlRequests(current, "InsertUserBookRead")).toEqual([]);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toEqual([]);
    expect(cacheWrites(current)).toEqual([
      {
        bookUid: UID_A,
        provider: "hardcover",
        hardcoverBookId: 42,
        rating: 4.5,
        status: "Did Not Finish",
        userBookId: 777,
        progress: null,
        progressPages: 40,
        editionId: 101,
      },
    ]);
  });

  it("leaves an unshelved Read pick to the queued finish push", async () => {
    current = await harness({
      sidecar: {
        match: MATCH,
        pending: [
          {
            bookUid: UID_A,
            provider: "hardcover",
            progressPercent: 100,
            queuedAt: "2026-01-01T00:01:00.000Z",
          },
        ],
      },
      library: {},
    });

    const result = await current.matcher.setStatus({ bookUid: UID_A, status: "read" });

    expect(graphqlRequests(current, "InsertStatusUserBook")).toEqual([]);
    expect(graphqlRequests(current, "UpdateUserBookStatus")).toEqual([]);
    expect(result).toEqual({ rating: null, status: "Read" });
    expect(await cachedUserBook(current)).toMatchObject({ status: "Read" });
  });

  it("the Read pick and the queued finish push insert the entry exactly once", async () => {
    current = await harness({
      sidecar: {
        match: MATCH,
        pending: [
          {
            bookUid: UID_A,
            provider: "hardcover",
            progressPercent: 100,
            queuedAt: "2026-01-01T00:01:00.000Z",
          },
        ],
      },
      library: {},
    });
    const clock = new Clock();
    sync = makeSync(current, clock);

    await current.matcher.setStatus({ bookUid: UID_A, status: "read" });
    await queue(sync, true);
    await clock.advance(0);

    expect(graphqlRequests(current, "InsertStatusUserBook")).toEqual([]);
    const inserted = graphqlVariables(current, "InsertProgressUserBook");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.object).toMatchObject({ book_id: 42, status_id: 3, edition_id: 101 });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    expect(await cachedUserBook(current)).toMatchObject({ status: "Read", userBookId: 8100 });
  });

  it("inserts the Read entry itself when no finish push is queued", async () => {
    current = await harness({ sidecar: { match: MATCH }, library: {} });

    const result = await current.matcher.setStatus({ bookUid: UID_A, status: "read" });

    expect(graphqlVariables(current, "InsertStatusUserBook")[0]?.object).toMatchObject({
      book_id: 42,
      status_id: 3,
      edition_id: 101,
    });
    expect(result).toEqual({ rating: null, status: "Read", userBookId: 8100 });
  });

  it("refuses a book without a match before any GraphQL", async () => {
    current = await harness({ sidecar: { match: null } });

    await expect(current.matcher.setStatus({ bookUid: UID_A, status: "read" })).rejects.toThrow(
      /not matched/i,
    );
    expect(graphqlRequests(current, "ReaderUserBook")).toEqual([]);
    expect(graphqlRequests(current, "InsertStatusUserBook")).toEqual([]);
    expect(graphqlRequests(current, "UpdateUserBookStatus")).toEqual([]);
    expect(cacheWrites(current)).toEqual([]);
  });

  it("a push after a picker-originated status carries position only", async () => {
    const options = { ...baseOptions(), library: {} };
    current = await harness(options);
    const clock = new Clock();
    sync = makeSync(current, clock);

    await current.matcher.setStatus({ bookUid: UID_A, status: "paused" });
    expect(graphqlVariables(current, "InsertStatusUserBook")[0]?.object).toMatchObject({
      book_id: BOOK_ID,
      status_id: 4,
    });

    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      queuedAt: "2026-01-01T00:02:00.000Z",
    });
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(0);
    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 100,
    });
    expect(await cachedUserBook(current)).toMatchObject({ status: "Paused", progressPages: 100 });
  });
});
