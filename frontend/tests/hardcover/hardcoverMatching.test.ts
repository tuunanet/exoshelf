import { afterEach, describe, expect, it } from "vite-plus/test";

import type { HardcoverFacts } from "../../../electron/shared/hardcoverMatch";
import {
  UID_A,
  UID_B,
  coverRequests,
  graphqlRequests,
  harness,
  seed,
  type Harness,
} from "./matchingHarness";

describe("HardcoverMatcher", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("links silently when an ISBN resolves to exactly one book", async () => {
    current = await harness();
    seed(current, {
      id: 42,
      title: "Project Hail Mary",
      slug: "project-hail-mary",
      release_year: 2021,
      rating: 4.5,
      ratings_count: 9218,
      cached_tags: { Genre: ["Science Fiction", "Adventure"] },
      image: { url: `${current.server.baseUrl}/covers/42.jpg` },
      contributions: [{ contribution: "Author", author: { name: "Andy Weir" } }],
      book_series: [{ position: 1, series: { name: "Hail Mary" } }],
      editions: [
        {
          id: 7,
          edition_format: "audiobook",
          reading_format_id: 2,
          audio_seconds: 54_000,
          pages: null,
          users_read_count: 9000,
          isbn_13: "9780547928227",
        },
        {
          id: 8,
          edition_format: "ebook",
          reading_format_id: 4,
          audio_seconds: 0,
          pages: 496,
          users_read_count: 800,
          isbn_13: "9780547928227",
          publisher: { name: "Ballantine" },
        },
        {
          id: 9,
          edition_format: "hardcover",
          reading_format_id: 1,
          audio_seconds: 0,
          pages: 512,
          users_read_count: 500,
          isbn_13: "9780547928227",
        },
      ],
    });

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "978-0-547-92822-7",
      title: "Project Hail Mary",
      author: "Andy Weir",
    });

    expect(outcome).toEqual({ outcome: "linked" });
    const isbnRequest = graphqlRequests(current, "BooksByIsbn")[0];
    expect(JSON.parse(isbnRequest!).variables.isbn).toBe("9780547928227");
    expect(graphqlRequests(current, "SearchIds")).toHaveLength(0);
    // One auto-match spends at most two catalog units (the ISBN lookup and the
    // accepted book read); the sign-in probe is auth, not a catalog read.
    const catalogUnits = current.server
      .requestsFor("/v1/graphql")
      .filter((request) => !request.body.includes("me {"));
    expect(catalogUnits.length).toBeLessThanOrEqual(2);

    const link = current.sidecar.calls.find((entry) => entry.method === "link_provider_book");
    expect(link?.params).toEqual({ bookUid: UID_A, provider: "hardcover", remoteId: "42" });

    const store = current.sidecar.calls.find((entry) => entry.method === "set_provider_match");
    const facts = store?.params?.facts as HardcoverFacts;
    expect(facts.hardcoverBookId).toBe(42);
    expect(facts.title).toBe("Project Hail Mary");
    expect(facts.authors).toEqual(["Andy Weir"]);
    expect(facts.genres).toEqual(["Science Fiction", "Adventure"]);
    expect(facts.series).toEqual({ name: "Hail Mary", position: "1" });
    expect(facts.rating).toBe(4.5);
    expect(facts.ratingsCount).toBe(9218);
    // The most-read edition is an audiobook, so the switch list and the match skip it.
    expect(store?.params?.editionId).toBe(8);
    expect(facts.edition?.pages).toBe(496);
    expect(facts.edition?.publisher).toBe("Ballantine");
    expect(facts.editions.map((edition) => edition.id)).toEqual([8, 9]);
    expect(typeof store?.params?.coverBytes).toBe("string");
    expect(store?.params?.coverMediaType).toBe("image/jpeg");
    expect(current.sidecar.methods()).not.toContain("record_provider_match_miss");
  });

  it("suggests when an ISBN resolves to more than one book", async () => {
    current = await harness();
    for (const id of [10, 11]) {
      seed(current, {
        id,
        title: `Twin ${id}`,
        slug: `twin-${id}`,
        cached_tags: { Genre: ["Fantasy"] },
        image: { url: `${current.server.baseUrl}/covers/${id}.jpg` },
        contributions: [{ contribution: "Author", author: { name: "Sam Writer" } }],
        editions: [
          {
            id: id * 10,
            edition_format: "hardcover",
            reading_format_id: 1,
            audio_seconds: 0,
            pages: 300,
            users_read_count: id,
            isbn_13: "9781111111111",
          },
        ],
      });
    }

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "9781111111111",
      title: "Twin",
      author: null,
    });

    expect(outcome).toEqual({
      outcome: "suggestions",
      candidates: [
        {
          hardcoverBookId: 10,
          title: "Twin 10",
          author: "Sam Writer",
          year: null,
          coverPath: "/covers/cached-1.png",
        },
        {
          hardcoverBookId: 11,
          title: "Twin 11",
          author: "Sam Writer",
          year: null,
          coverPath: "/covers/cached-2.png",
        },
      ],
    });
    expect(current.sidecar.methods()).not.toContain("link_provider_book");
    expect(current.sidecar.methods()).not.toContain("set_provider_match");
    const cached = current.sidecar.calls.filter((entry) => entry.method === "cache_provider_cover");
    expect(cached).toHaveLength(2);
    expect(typeof cached[0]?.params?.bytes).toBe("string");
    expect(cached[0]?.params?.mediaType).toBe("image/jpeg");
  });

  it("suggests at most five search results and downloads each cover once", async () => {
    current = await harness();
    for (let id = 1; id <= 6; id += 1) {
      seed(current, {
        id,
        title: `Dune ${id}`,
        slug: `dune-${id}`,
        release_year: 2000 + id,
        image: { url: `${current.server.baseUrl}/covers/${id}.jpg` },
        contributions: [{ contribution: "Author", author: { name: "Frank Herbert" } }],
        editions: [],
      });
    }

    const first = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: null,
      title: "Dune",
      author: "Frank Herbert",
    });

    expect(first).toMatchObject({ outcome: "suggestions" });
    const candidates = (
      first as { candidates: Array<{ hardcoverBookId: number; coverPath: string | null }> }
    ).candidates;
    expect(candidates.map((candidate) => candidate.hardcoverBookId)).toEqual([1, 2, 3, 4, 5]);
    expect(candidates.every((candidate) => candidate.coverPath !== null)).toBe(true);
    expect(coverRequests(current)).toHaveLength(5);
    expect(
      current.sidecar.calls.filter((entry) => entry.method === "cache_provider_cover"),
    ).toHaveLength(5);

    // The cover memo keeps a second book's suggestions from refetching anything.
    const second = await current.matcher.matchBook({
      bookUid: UID_B,
      isbn: null,
      title: "Dune",
      author: "Frank Herbert",
    });
    expect(second).toMatchObject({ outcome: "suggestions" });
    expect(coverRequests(current)).toHaveLength(5);
    expect(
      current.sidecar.calls.filter((entry) => entry.method === "cache_provider_cover"),
    ).toHaveLength(5);
  });

  it("records a miss when neither the ISBN nor the search finds anything", async () => {
    current = await harness();

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "9780000000000",
      title: "Nothing Like It",
      author: "Nobody",
    });

    expect(outcome).toEqual({ outcome: "not-found" });
    expect(current.sidecar.methods()).toContain("record_provider_match_miss");
    expect(current.sidecar.methods()).not.toContain("link_provider_book");
  });

  it("stays off the network while a recorded miss is still fresh", async () => {
    current = await harness({
      sidecar: { missCheckedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() },
    });
    seed(current, { id: 5, title: "Fresh Miss", slug: "fresh-miss", editions: [] });
    const before = current.server.requestsFor("/v1/graphql").length;

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: null,
      title: "Fresh Miss",
      author: null,
    });

    expect(outcome).toEqual({ outcome: "not-found" });
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(before);
    expect(current.sidecar.methods()).not.toContain("record_provider_match_miss");
  });

  it("retries after a recorded miss has aged out", async () => {
    current = await harness({
      sidecar: { missCheckedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() },
    });
    seed(current, { id: 5, title: "Old Miss", slug: "old-miss", editions: [] });

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: null,
      title: "Old Miss",
      author: null,
    });

    expect(outcome).toMatchObject({ outcome: "suggestions" });
  });

  it("propagates a server failure without recording a miss", async () => {
    current = await harness();
    seed(current, { id: 9, title: "Doomed", slug: "doomed", editions: [] });
    current.server.enqueueGraphql({ status: 500, body: "boom" });

    await expect(
      current.matcher.matchBook({
        bookUid: UID_A,
        isbn: "9780000000009",
        title: "Doomed",
        author: null,
      }),
    ).rejects.toThrow(/500/);

    expect(current.sidecar.methods()).not.toContain("record_provider_match_miss");
    expect(current.sidecar.methods()).not.toContain("link_provider_book");
  });

  it("rejects a rate limit promptly, without retrying or recording a miss", async () => {
    current = await harness();
    seed(current, { id: 9, title: "Throttled", slug: "throttled", editions: [] });
    current.server.enqueueGraphql({ status: 429, headers: { "retry-after": "60" }, body: "slow" });
    const before = current.server.requestsFor("/v1/graphql").length;

    await expect(
      current.matcher.matchBook({
        bookUid: UID_A,
        isbn: "9780000000009",
        title: "Throttled",
        author: null,
      }),
    ).rejects.toThrow(/429/);

    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(before + 1);
    expect(current.sidecar.methods()).not.toContain("record_provider_match_miss");
  });

  it("backfills a pre-slice-2 link from its remote id", async () => {
    current = await harness({ sidecar: { links: [{ provider: "hardcover", remoteId: "77" }] } });
    seed(current, {
      id: 77,
      title: "Backfill",
      slug: "backfill",
      contributions: [{ contribution: "Author", author: { name: "Ana Author" } }],
      editions: [],
    });

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "9780000000077",
      title: "Backfill",
      author: "Ana Author",
    });

    expect(outcome).toEqual({ outcome: "linked" });
    expect(graphqlRequests(current, "BooksByIsbn")).toHaveLength(0);
    expect(graphqlRequests(current, "SearchIds")).toHaveLength(0);
    const store = current.sidecar.calls.find((entry) => entry.method === "set_provider_match");
    const backfilled = store?.params?.facts as HardcoverFacts;
    expect(backfilled.hardcoverBookId).toBe(77);
  });

  it("does nothing when the book already has a match", async () => {
    current = await harness({
      sidecar: {
        match: {
          editionId: 8,
          facts: { hardcoverBookId: 42, title: "Already", editions: [], edition: null },
          coverPath: "/covers/existing.png",
        },
      },
    });
    seed(current, { id: 42, title: "Already", slug: "already", editions: [] });
    const before = current.server.requestsFor("/v1/graphql").length;

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "9780000000042",
      title: "Already",
      author: null,
    });

    expect(outcome).toEqual({ outcome: "linked" });
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(before);
    expect(current.sidecar.methods()).toEqual(["get_provider_match_state"]);
  });

  it("keeps the match when the cover cannot be downloaded", async () => {
    current = await harness();
    seed(current, {
      id: 61,
      title: "No Cover",
      slug: "no-cover",
      image: { url: `${current.server.baseUrl}/missing-cover.jpg` },
      editions: [
        {
          id: 610,
          edition_format: "ebook",
          reading_format_id: 4,
          audio_seconds: 0,
          pages: 100,
          users_read_count: 1,
          isbn_13: "9780000000061",
        },
      ],
    });

    const outcome = await current.matcher.matchBook({
      bookUid: UID_A,
      isbn: "9780000000061",
      title: "No Cover",
      author: null,
    });

    expect(outcome).toEqual({ outcome: "linked" });
    const store = current.sidecar.calls.find((entry) => entry.method === "set_provider_match");
    expect(store?.params).not.toHaveProperty("coverBytes");
  });

  it("runs one match at a time", async () => {
    current = await harness({ graphqlDelayMs: 15, sidecar: { delayMs: 5 } });
    for (const id of [1, 2]) {
      seed(current, {
        id,
        title: `Serial ${id}`,
        slug: `serial-${id}`,
        editions: [
          {
            id: id * 10,
            edition_format: "hardcover",
            reading_format_id: 1,
            audio_seconds: 0,
            pages: 100,
            users_read_count: 1,
            isbn_13: id === 1 ? "9780000000001" : "9780000000002",
          },
        ],
      });
    }
    const [first, second] = await Promise.all([
      current.matcher.matchBook({
        bookUid: UID_A,
        isbn: "9780000000001",
        title: "Serial 1",
        author: null,
      }),
      current.matcher.matchBook({
        bookUid: UID_B,
        isbn: "9780000000002",
        title: "Serial 2",
        author: null,
      }),
    ]);

    expect(first).toEqual({ outcome: "linked" });
    expect(second).toEqual({ outcome: "linked" });
    expect(current.graphqlCounters.max).toBe(1);
    expect(current.sidecar.counters.maxInFlight).toBe(1);
    const isbnLookups = graphqlRequests(current, "BooksByIsbn").map(
      (body) => (JSON.parse(body) as { variables: { isbn: string } }).variables.isbn,
    );
    // Both lookups ran; their order is an implementation detail the next
    // assert on `maxInFlight` already covers.
    expect([...isbnLookups].sort()).toEqual(["9780000000001", "9780000000002"]);
  });
});
