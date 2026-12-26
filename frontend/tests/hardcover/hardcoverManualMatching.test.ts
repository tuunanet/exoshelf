import { afterEach, describe, expect, it } from "vite-plus/test";

import type { HardcoverFacts } from "../../../electron/shared/hardcoverMatch";
import { HardcoverMatcher } from "../../../electron/main/hardcoverMatching";
import { UID_A, UID_B, graphqlRequests, harness, seed, type Harness } from "./matchingHarness";

describe("HardcoverMatcher manual matching", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("accepts the stable id link form and the slug link form", async () => {
    current = await harness();
    seed(current, {
      id: 42,
      title: "Project Hail Mary",
      slug: "project-hail-mary",
      editions: [],
    });

    await expect(
      current.matcher.pasteLink({ bookUid: UID_A, url: "https://hardcover.app/id/book/42" }),
    ).resolves.toEqual({});
    const accepted = current.sidecar.calls.find((entry) => entry.method === "set_provider_match");
    const facts = accepted?.params?.facts as HardcoverFacts;
    expect(facts.hardcoverBookId).toBe(42);

    await expect(
      current.matcher.pasteLink({ bookUid: UID_B, url: "hardcover.app/books/project-hail-mary" }),
    ).resolves.toEqual({});
    expect(graphqlRequests(current, "BooksBySlug")).toHaveLength(1);
    const second = current.sidecar.calls.filter(
      (entry) => entry.method === "set_provider_match",
    )[1];
    const slugFacts = second?.params?.facts as HardcoverFacts;
    expect(slugFacts.hardcoverBookId).toBe(42);
  });

  it("refuses a link that is not a Hardcover book link", async () => {
    current = await harness();

    await expect(
      current.matcher.pasteLink({ bookUid: UID_A, url: "https://example.com/id/book/42" }),
    ).rejects.toThrow(/doesn't look like a Hardcover link/);
    await expect(
      current.matcher.pasteLink({ bookUid: UID_A, url: "https://hardcover.app/author/someone" }),
    ).rejects.toThrow(/doesn't look like a Hardcover link/);
    await expect(
      current.matcher.pasteLink({ bookUid: UID_A, url: "not a url at all" }),
    ).rejects.toThrow(/doesn't look like a Hardcover link/);
    expect(current.sidecar.methods()).toEqual([]);
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(1);
  });

  it("reports a slug that resolves to no book", async () => {
    current = await harness();

    await expect(
      current.matcher.pasteLink({ bookUid: UID_A, url: "https://hardcover.app/books/nope" }),
    ).rejects.toThrow(/no book/i);
  });

  it("returns manual search results in Hardcover's rank order", async () => {
    current = await harness({ searchIds: [3, 1, 2] });
    for (const id of [1, 2, 3]) {
      seed(current, {
        id,
        title: `Alpha ${id}`,
        slug: `alpha-${id}`,
        release_year: 2010 + id,
        image: { url: `${current.server.baseUrl}/covers/${id}.jpg` },
        contributions: [{ contribution: "Author", author: { name: "Ada Author" } }],
        editions: [],
      });
    }

    const result = await current.matcher.searchBooks({ title: "Alpha", author: "Ada Author" });

    expect(result.candidates.map((candidate) => candidate.hardcoverBookId)).toEqual([3, 1, 2]);
    expect(result.candidates.map((candidate) => candidate.coverPath)).toEqual([
      "/covers/cached-1.png",
      "/covers/cached-2.png",
      "/covers/cached-3.png",
    ]);
    const searchRequest = graphqlRequests(current, "SearchIds")[0];
    expect(JSON.parse(searchRequest!).variables.q).toBe("Alpha Ada Author");
  });

  it("reads the reader's own user book from the list-shaped me and stores it", async () => {
    current = await harness({ library: { 42: [{ rating: 4.5, status: "Currently Reading" }] } });

    const userBook = await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });

    expect(userBook).toMatchObject({ rating: 4.5, status: "Currently Reading" });
    expect(
      current.sidecar.calls.find((entry) => entry.method === "set_provider_match_user_book")
        ?.params,
    ).toMatchObject({
      bookUid: UID_A,
      provider: "hardcover",
      rating: 4.5,
      status: "Currently Reading",
      userBookId: 5000,
    });
  });

  it("drops a display read that lands after the verified account changed", async () => {
    current = await harness({ library: { 42: [{ rating: 4.5, status: "Currently Reading" }] } });
    let epoch = 0;
    const matcher = new HardcoverMatcher({
      graphql: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
        const result = await current!.adapter.graphql<T>(query, variables);
        // The verified account changes while the display read is in flight.
        if (query.includes("ReaderUserBook")) epoch += 1;
        return result;
      },
      fetch: (input, init) => fetch(input, init),
      sidecar: current.sidecar,
      identity: { epoch: () => epoch },
    });

    const userBook = await matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });

    expect(userBook).toMatchObject({ rating: 4.5, status: "Currently Reading" });
    expect(
      current.sidecar.calls.some((entry) => entry.method === "set_provider_match_user_book"),
    ).toBe(false);
  });

  it("rejects a delayed display read when the book is re-pointed mid-flight", async () => {
    current = await harness({
      library: { 42: [{ id: 5000, rating: 4.5, status: "Currently Reading" }] },
      reads: { 42: { id: 900, progress: 0.5, progress_pages: 200, edition_id: 11 } },
    });
    seed(current, { id: 42, title: "Book A", slug: "book-a", editions: [] });
    seed(current, { id: 43, title: "Book B", slug: "book-b", editions: [] });
    await current.matcher.acceptMatch({ bookUid: UID_A, hardcoverBookId: 42 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const matcher = new HardcoverMatcher({
      graphql: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
        if (query.includes("ReaderUserBook")) {
          readStarted();
          await gate;
        }
        return current!.adapter.graphql<T>(query, variables);
      },
      fetch: (input, init) => fetch(input, init),
      sidecar: current.sidecar,
      identity: { epoch: () => 0 },
    });
    const pending = matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });
    await started;

    await current.sidecar.call("link_provider_book", {
      bookUid: UID_A,
      provider: "hardcover",
      remoteId: "43",
    });
    await current.sidecar.call("set_provider_match", {
      bookUid: UID_A,
      provider: "hardcover",
      editionId: 12,
      facts: { hardcoverBookId: 43, slug: "book-b", title: "Book B", editions: [] },
    });
    release();

    await expect(pending).rejects.toThrow(/book|identity|changed/i);
    const state = (await current.sidecar.call("get_provider_match_state", {
      bookUid: UID_A,
      provider: "hardcover",
    })) as { userBook: unknown };
    expect(state.userBook).toBeNull();
  });

  it("tolerates an object-shaped me from an older answer", async () => {
    current = await harness({
      library: { 42: [{ rating: 3, status: "Read" }] },
      userBookShape: "object",
    });

    const userBook = await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });

    expect(userBook).toMatchObject({ rating: 3, status: "Read" });
  });

  it("stores the latest read position with the user book", async () => {
    current = await harness({
      library: { 42: [{ rating: 4.5, status: "Currently Reading" }] },
      reads: { 42: { progress: 0.5, progress_pages: 200, edition_id: 11 } },
    });

    const userBook = await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });

    expect(userBook).toMatchObject({
      rating: 4.5,
      status: "Currently Reading",
      progress: 0.5,
      progressPages: 200,
      editionId: 11,
    });
    expect(
      current.sidecar.calls.find((entry) => entry.method === "set_provider_match_user_book")
        ?.params,
    ).toMatchObject({ progress: 0.5, progressPages: 200, editionId: 11 });
  });

  it("clears the cached user book for a book outside the reader's library", async () => {
    current = await harness({ library: {} });

    const userBook = await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: 42 });

    expect(userBook).toBeNull();
    expect(
      current.sidecar.calls.find((entry) => entry.method === "set_provider_match_user_book")
        ?.params,
    ).toMatchObject({
      bookUid: UID_A,
      provider: "hardcover",
      rating: null,
      status: null,
    });
  });
});
