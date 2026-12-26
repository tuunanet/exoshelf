import { afterEach, describe, expect, it } from "vite-plus/test";

import { UID_A, graphqlRequests, graphqlVariables, harness, type Harness } from "./matchingHarness";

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

function userBookWrites(current: Harness) {
  return current.sidecar.calls
    .filter((entry) => entry.method === "set_provider_match_user_book")
    .map((entry) => entry.params);
}

describe("HardcoverMatcher ratings", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("updates an existing library entry with the rating and caches the answer", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 2, status: "Currently Reading" }] },
    });

    const result = await current.matcher.setRating({ bookUid: UID_A, rating: 4.5 });

    expect(result).toEqual({ rating: 4.5, status: "Currently Reading" });
    expect(graphqlVariables(current, "UpdateUserBookRating")).toEqual([
      { id: 777, object: { rating: 4.5 } },
    ]);
    expect(userBookWrites(current)).toEqual([
      {
        bookUid: UID_A,
        provider: "hardcover",
        hardcoverBookId: 42,
        rating: 4.5,
        status: "Currently Reading",
      },
    ]);
  });

  it("inserts a missing library entry with the matched edition and Want to Read", async () => {
    current = await harness({ sidecar: { match: MATCH }, library: {} });

    const result = await current.matcher.setRating({ bookUid: UID_A, rating: 5 });

    expect(result).toEqual({ rating: 5, status: "Want to Read" });
    const objects = graphqlVariables(current, "InsertRatedUserBook").map(
      (variables) => variables?.object,
    );
    expect(objects).toEqual([{ book_id: 42, edition_id: 101, status_id: 1, rating: 5 }]);
    expect(objects[0]).not.toHaveProperty("privacy_setting_id");
    expect(userBookWrites(current)).toEqual([
      {
        bookUid: UID_A,
        provider: "hardcover",
        hardcoverBookId: 42,
        rating: 5,
        status: "Want to Read",
      },
    ]);
  });

  it("omits the edition when the match has none", async () => {
    current = await harness({
      sidecar: {
        match: {
          ...MATCH,
          editionId: null,
          facts: { ...MATCH.facts, edition: null },
        },
      },
      library: {},
    });

    await current.matcher.setRating({ bookUid: UID_A, rating: 3 });

    const objects = graphqlVariables(current, "InsertRatedUserBook").map(
      (variables) => variables?.object,
    );
    expect(objects).toEqual([{ book_id: 42, status_id: 1, rating: 3 }]);
  });

  it("clears an existing entry's rating with a null update", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 4.5, status: "Read" }] },
    });

    const result = await current.matcher.setRating({ bookUid: UID_A, rating: null });

    expect(result).toEqual({ rating: null, status: "Read" });
    expect(graphqlVariables(current, "UpdateUserBookRating")).toEqual([
      { id: 777, object: { rating: null } },
    ]);
    expect(userBookWrites(current)).toEqual([
      {
        bookUid: UID_A,
        provider: "hardcover",
        hardcoverBookId: 42,
        rating: null,
        status: "Read",
      },
    ]);
  });

  it("clears the cache without a mutation when a missing entry is cleared", async () => {
    current = await harness({ sidecar: { match: MATCH }, library: {} });

    const result = await current.matcher.setRating({ bookUid: UID_A, rating: null });

    expect(result).toEqual({ rating: null, status: null });
    expect(graphqlRequests(current, "InsertRatedUserBook")).toEqual([]);
    expect(graphqlRequests(current, "UpdateUserBookRating")).toEqual([]);
    expect(userBookWrites(current)).toEqual([
      {
        bookUid: UID_A,
        provider: "hardcover",
        hardcoverBookId: 42,
        rating: null,
        status: null,
      },
    ]);
  });

  it("rejects a mutation payload error without writing the cache", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 2, status: "Read" }] },
      mutationError: "rating must be a half star",
    });

    await expect(current.matcher.setRating({ bookUid: UID_A, rating: 4.5 })).rejects.toThrow(
      /could not save your rating: rating must be a half star/,
    );
    expect(userBookWrites(current)).toEqual([]);
  });

  it("rejects a non-string mutation payload error without writing the cache", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 2, status: "Read" }] },
      mutationError: 422,
    });

    await expect(current.matcher.setRating({ bookUid: UID_A, rating: 4.5 })).rejects.toThrow(
      /could not save your rating: 422/,
    );
    expect(userBookWrites(current)).toEqual([]);
  });

  it("rejects a null mutation data envelope without writing the cache", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: { 42: [{ id: 777, rating: 2, status: "Read" }] },
      mutationData: "null",
    });

    await expect(current.matcher.setRating({ bookUid: UID_A, rating: 4.5 })).rejects.toThrow(
      /could not save your rating: no response from Hardcover/,
    );
    expect(userBookWrites(current)).toEqual([]);
  });

  it("rejects a mutation response with no user book without writing the cache", async () => {
    current = await harness({
      sidecar: { match: MATCH },
      library: {},
      mutationSelection: "absent",
    });

    await expect(current.matcher.setRating({ bookUid: UID_A, rating: 4 })).rejects.toThrow(
      /no user book in the response/,
    );
    expect(userBookWrites(current)).toEqual([]);
  });

  it("refuses to rate a book without a match before any GraphQL", async () => {
    current = await harness({ sidecar: { match: null } });

    await expect(current.matcher.setRating({ bookUid: UID_A, rating: 4 })).rejects.toThrow(
      /not matched/i,
    );
    expect(graphqlRequests(current, "ReaderUserBook")).toEqual([]);
    expect(graphqlRequests(current, "InsertRatedUserBook")).toEqual([]);
    expect(userBookWrites(current)).toEqual([]);
  });
});
