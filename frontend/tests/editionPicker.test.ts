import { describe, expect, it } from "vite-plus/test";

import { candidateLabel, filterEditionCandidates } from "@/components/books/editionPicker";
import type { CollectionSummary, EditionBook } from "@/types/domain";

function candidate(overrides: Partial<EditionBook> & Pick<EditionBook, "id">): EditionBook {
  return {
    bookUid: `uid-${overrides.id}`,
    title: null,
    author: null,
    inLibrary: true,
    progressPercent: null,
    providers: [],
    ...overrides,
  };
}

function collection(id: number, name: string, bookIds: number[]): CollectionSummary {
  return {
    id,
    name,
    createdAt: "2026-01-01T00:00:00Z",
    bookIds,
    memberships: [],
  };
}

const CANDIDATES: EditionBook[] = [
  candidate({ id: 1, title: "The Design of Web APIs", author: "Arnaud Lauret" }),
  candidate({ id: 2, title: "a lower case title", author: null }),
  candidate({ id: 3, title: "Moby Dick", author: "Herman Melville", inLibrary: false }),
];

const mobyDick = CANDIDATES[2];
if (mobyDick === undefined) throw new Error("fixture candidate missing");

describe("candidateLabel", () => {
  it("falls back for missing title and author like the old select options did", () => {
    expect(candidateLabel(candidate({ id: 4 }))).toBe("Unknown title · Unknown author (Library)");
    expect(candidateLabel(candidate({ id: 5, title: "  ", author: "  " }))).toBe(
      "Unknown title · Unknown author (Library)",
    );
  });

  it("names the surface a detached record belongs to", () => {
    expect(candidateLabel(mobyDick)).toBe("Moby Dick · Herman Melville (Detached records)");
  });
});

describe("filterEditionCandidates", () => {
  it("keeps everything when neither query nor scope is set", () => {
    expect(
      filterEditionCandidates(CANDIDATES, { query: "", scopeIds: [], collections: [] }),
    ).toEqual(CANDIDATES);
  });

  it("matches the displayed title or author case-insensitively", () => {
    const byTitle = filterEditionCandidates(CANDIDATES, {
      query: "web apis",
      scopeIds: [],
      collections: [],
    });
    expect(byTitle.map((entry) => entry.id)).toEqual([1]);

    const byAuthor = filterEditionCandidates(CANDIDATES, {
      query: "MELVILLE",
      scopeIds: [],
      collections: [],
    });
    expect(byAuthor.map((entry) => entry.id)).toEqual([3]);
  });

  it("ignores whitespace around the query", () => {
    expect(
      filterEditionCandidates(CANDIDATES, { query: "  moby  ", scopeIds: [], collections: [] }),
    ).toEqual([CANDIDATES[2]]);
  });

  it("reports a miss as an empty list, not an error", () => {
    expect(
      filterEditionCandidates(CANDIDATES, { query: "kowalski", scopeIds: [], collections: [] }),
    ).toEqual([]);
  });

  const collections = [
    collection(10, "APIs", [1]),
    collection(11, "Sea stories", [2]),
    collection(12, "Empty shelf", []),
  ];

  it("scopes to library books of the chosen collections", () => {
    const inAny = filterEditionCandidates(CANDIDATES, {
      query: "",
      scopeIds: [10, 11],
      collections,
    });
    expect(inAny.map((entry) => entry.id)).toEqual([1, 2]);
  });

  it("excludes detached records under a scope because they belong to no collection", () => {
    const scoped = filterEditionCandidates(CANDIDATES, {
      query: "moby",
      scopeIds: [11],
      collections,
    });
    expect(scoped).toEqual([]);
  });

  it("drops a scope that selects no collection", () => {
    const scoped = filterEditionCandidates(CANDIDATES, {
      query: "",
      scopeIds: [12],
      collections,
    });
    expect(scoped).toEqual([]);
  });

  it("applies query and scope together", () => {
    const both = filterEditionCandidates(CANDIDATES, {
      query: "the design",
      scopeIds: [11],
      collections,
    });
    expect(both).toEqual([]);
  });
});
