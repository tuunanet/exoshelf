import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { HardcoverCompare } from "../../../electron/main/hardcoverCompare";
import type {
  HardcoverBookMetadata,
  HardcoverMetadataForm,
} from "../../../electron/shared/hardcoverCompare";
import { UID_A, graphqlRequests, harness, seed, type Harness } from "./matchingHarness";

const FORM: HardcoverMetadataForm = {
  title: "Dune",
  subtitle: null,
  publisher: "Ace",
  language: "en",
  isbn: "9780441013593",
  description: null,
  publicationDate: "1965",
  series: "Dune",
  seriesIndex: 1,
  authors: ["Frank Herbert"],
  subjects: ["Science Fiction"],
};

const VIEW: HardcoverBookMetadata = {
  bookId: 1,
  effective: FORM,
  source: { ...FORM, title: "Local Dune" },
  overridden: {
    title: true,
    subtitle: false,
    publisher: true,
    language: false,
    isbn: false,
    description: false,
    publicationDate: false,
    series: true,
    cover: false,
    authors: false,
    subjects: false,
  },
  coverPath: null,
  sourceCoverPath: null,
};

interface Call {
  method: string;
  params?: Record<string, unknown>;
}

function sidecarFake(match: unknown, view: unknown = VIEW) {
  const calls: Call[] = [];
  return {
    calls,
    async call(method: string, params?: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === "get_provider_match_state") {
        return { match, missCheckedAt: null, userBook: null };
      }
      if (method === "get_book_metadata") return view;
      if (method === "cache_provider_cover") return { path: "/covers/cached-1.png" };
      return {};
    },
  };
}

function compareFor(
  current: Harness,
  sidecar: ReturnType<typeof sidecarFake>,
  readFile = vi.fn(async () => Buffer.from("cover")),
) {
  return new HardcoverCompare({
    graphql: (query, variables) => current.adapter.graphql(query, variables),
    sidecar,
    fetch: (input, init) => fetch(input, init),
    readFile,
  });
}

function seedDune(current: Harness, imageUrl?: string): void {
  seed(current, {
    id: 42,
    title: "Dune",
    subtitle: "Book One",
    description: "A desert epic.",
    release_date: "1965-08-01",
    release_year: 1965,
    cached_tags: { Genre: ["Science Fiction"] },
    ...(imageUrl === undefined ? {} : { image: { url: imageUrl } }),
    contributions: [{ contribution: "Author", author: { name: "Frank Herbert" } }],
    book_series: [{ position: 1, series: { name: "Dune" } }],
    editions: [
      {
        id: 101,
        edition_format: "paperback",
        pages: 412,
        publisher: { name: "Ace" },
        isbn_13: "9780441013593",
        isbn_10: "0441013597",
        subtitle: "Edition subtitle",
        release_date: "1990-09-01",
        language: { code2: "en", language: "English" },
      },
      {
        id: 202,
        edition_format: "hardcover",
        publisher: { name: "Chilton" },
        release_year: 1965,
        language: { code2: null, language: "English" },
      },
    ],
  });
}

describe("HardcoverCompare.readComparison", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("reads book and matched-edition fields in one catalog query", async () => {
    current = await harness();
    seedDune(current);
    const sidecar = sidecarFake({
      editionId: 101,
      facts: { hardcoverBookId: 42, edition: { id: 101 } },
      coverPath: "/covers/42.jpg",
    });

    const comparison = await compareFor(current, sidecar).readComparison({
      bookUid: UID_A,
      hardcoverBookId: 42,
    });

    expect(comparison).toEqual({
      hardcoverBookId: 42,
      coverPath: "/covers/42.jpg",
      fields: {
        title: "Dune",
        subtitle: "Book One",
        authors: ["Frank Herbert"],
        publisher: "Ace",
        language: "en",
        isbn: "9780441013593",
        publicationDate: "1990-09-01",
        series: "Dune",
        seriesIndex: 1,
        description: "A desert epic.",
        subjects: ["Science Fiction"],
      },
    });
    const reads = graphqlRequests(current, "HardcoverComparison");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain("canonical_id");
    expect(JSON.parse(reads[0]!).variables).toEqual({ id: 42 });
  });

  it("falls back to the cached facts edition when no edition is selected", async () => {
    current = await harness();
    seedDune(current);
    const sidecar = sidecarFake({
      editionId: null,
      facts: { hardcoverBookId: 42, edition: { id: 202 } },
      coverPath: null,
    });

    const comparison = await compareFor(current, sidecar).readComparison({
      bookUid: UID_A,
      hardcoverBookId: 42,
    });

    expect(comparison.fields.publisher).toBe("Chilton");
    expect(comparison.fields.language).toBe("English");
    expect(comparison.coverPath).toBeNull();
  });

  it("returns edition-scoped nulls when the matched edition is absent", async () => {
    current = await harness();
    seedDune(current);
    const sidecar = sidecarFake({
      editionId: 999,
      facts: { hardcoverBookId: 42, edition: null },
      coverPath: null,
    });

    const comparison = await compareFor(current, sidecar).readComparison({
      bookUid: UID_A,
      hardcoverBookId: 42,
    });

    expect(comparison.fields).toMatchObject({
      title: "Dune",
      publisher: null,
      language: null,
      isbn: null,
      publicationDate: "1965-08-01",
      series: "Dune",
      seriesIndex: 1,
    });
  });

  it("caches the catalog cover when the match has no artwork", async () => {
    current = await harness();
    seedDune(current, `${current.server.baseUrl}/covers/42.jpg`);
    const sidecar = sidecarFake({ editionId: 101, facts: {}, coverPath: null });

    const comparison = await compareFor(current, sidecar).readComparison({
      bookUid: UID_A,
      hardcoverBookId: 42,
    });

    expect(comparison.coverPath).toBe("/covers/cached-1.png");
    expect(sidecar.calls.map((call) => call.method)).toContain("cache_provider_cover");
  });
});

describe("HardcoverCompare.applyMetadata", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("applies overrides without touching the cover when it is not selected", async () => {
    current = await harness();
    const sidecar = sidecarFake({ editionId: 101, facts: {}, coverPath: "/covers/42.jpg" });
    const readFile = vi.fn(async () => Buffer.from("cover"));

    const view = await compareFor(current, sidecar, readFile).applyMetadata({
      bookId: 1,
      bookUid: UID_A,
      form: FORM,
      applyCover: false,
    });

    expect(view).toBe(VIEW);
    expect(readFile).not.toHaveBeenCalled();
    expect(sidecar.calls.map((call) => call.method)).toEqual([
      "apply_book_metadata",
      "get_book_metadata",
    ]);
    expect(sidecar.calls[0]?.params).toEqual({ bookId: 1, form: FORM });
  });

  it("reads the cached cover bytes and sends them as base64 after the overrides", async () => {
    current = await harness();
    const sidecar = sidecarFake({ editionId: 101, facts: {}, coverPath: "/covers/42.jpg" });
    const readFile = vi.fn(async () => Buffer.from("cover"));

    await compareFor(current, sidecar, readFile).applyMetadata({
      bookId: 1,
      bookUid: UID_A,
      form: FORM,
      applyCover: true,
    });

    expect(readFile).toHaveBeenCalledWith("/covers/42.jpg");
    expect(sidecar.calls.map((call) => call.method)).toEqual([
      "get_provider_match_state",
      "apply_book_metadata",
      "set_book_cover_bytes",
      "get_book_metadata",
    ]);
    expect(sidecar.calls[2]?.params).toEqual({
      bookId: 1,
      bytes: Buffer.from("cover").toString("base64"),
    });
  });

  it("fails before writing anything when the cover cannot be read", async () => {
    current = await harness();
    const sidecar = sidecarFake({ editionId: 101, facts: {}, coverPath: "/covers/42.jpg" });

    await expect(
      compareFor(
        current,
        sidecar,
        vi.fn(async () => Promise.reject(new Error("gone"))),
      ).applyMetadata({ bookId: 1, bookUid: UID_A, form: FORM, applyCover: true }),
    ).rejects.toThrow(/could not be read/);
    expect(sidecar.calls.map((call) => call.method)).toEqual(["get_provider_match_state"]);
  });

  it("refuses a cover request when the match has no cached artwork", async () => {
    current = await harness();
    const sidecar = sidecarFake(null);
    const readFile = vi.fn(async () => Buffer.from("cover"));

    await expect(
      compareFor(current, sidecar, readFile).applyMetadata({
        bookId: 1,
        bookUid: UID_A,
        form: FORM,
        applyCover: true,
      }),
    ).rejects.toThrow(/not available/);
    expect(readFile).not.toHaveBeenCalled();
    expect(sidecar.calls.map((call) => call.method)).toEqual(["get_provider_match_state"]);
  });

  it("applies a cover cached by the comparison read", async () => {
    current = await harness();
    seedDune(current, `${current.server.baseUrl}/covers/42.jpg`);
    const sidecar = sidecarFake({ editionId: 101, facts: {}, coverPath: null });
    const readFile = vi.fn(async () => Buffer.from("cover"));
    const compare = compareFor(current, sidecar, readFile);

    await compare.readComparison({ bookUid: UID_A, hardcoverBookId: 42 });
    await compare.applyMetadata({
      bookId: 1,
      bookUid: UID_A,
      form: FORM,
      applyCover: true,
    });

    expect(readFile).toHaveBeenCalledWith("/covers/cached-1.png");
    expect(sidecar.calls.map((call) => call.method)).toContain("set_book_cover_bytes");
  });
});
