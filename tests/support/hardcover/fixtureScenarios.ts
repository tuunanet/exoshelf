import type { HardcoverFixtureScenario } from "./fixtureState";

export const minimalBookFixture = {
  id: 328491,
  title: "A Minimal Book",
  subtitle: "A Very Small Edition",
  description: "A tiny EPUB used as a test fixture, now with Hardcover details.",
  slug: "a-minimal-book",
  releaseYear: 1843,
  releaseDate: "1843-12-10",
  rating: 4.25,
  ratingsCount: 1200,
  genres: ["Classic", "Computing"],
  authors: ["Ada Lovelace"],
  series: { name: "Analytical Engines", position: 1 },
  cover: "minimal-book.jpg",
  editions: [
    {
      id: 1001,
      format: "Hardcover",
      readingFormatId: 1,
      pages: 120,
      releaseYear: 1843,
      releaseDate: "1843-12-10",
      isbn13: "9783161484100",
      isbn10: null,
      publisher: "Hardcover Press",
      language: "en",
      usersReadCount: 500,
    },
    {
      id: 1002,
      format: "Paperback",
      readingFormatId: 1,
      pages: 112,
      releaseYear: 1844,
      releaseDate: "1844-01-15",
      isbn13: "9783161484117",
      isbn10: null,
      publisher: "Paperback Press",
      language: "en",
      usersReadCount: 200,
    },
    {
      id: 1003,
      format: "Audiobook",
      readingFormatId: 2,
      audioSeconds: 3600,
      pages: null,
      releaseYear: 2020,
      isbn13: null,
      isbn10: null,
      publisher: "Audio Press",
      language: "en",
      usersReadCount: 900,
    },
  ],
};

export const minimalManualFixture = {
  id: 410001,
  title: "A Minimal Manual",
  slug: "a-minimal-manual",
  releaseYear: 2020,
  rating: 3.75,
  ratingsCount: 42,
  genres: ["Manual"],
  authors: ["Grace Hopper"],
  cover: "minimal-manual.jpg",
  editions: [
    {
      id: 2001,
      format: "Paperback",
      readingFormatId: 1,
      pages: 3,
      releaseYear: 2020,
      isbn13: null,
      isbn10: null,
      publisher: "Fixture Press",
      language: "en",
      usersReadCount: 18,
    },
  ],
};

export const duneFixture = {
  id: 777,
  title: "Dune",
  subtitle: "Book One of the Dune Chronicles",
  description: "A desert planet and a young heir.",
  slug: "dune",
  releaseYear: 1965,
  releaseDate: "1965-08-01",
  rating: 4.5,
  ratingsCount: 9999,
  genres: ["Science Fiction"],
  authors: ["Frank Herbert"],
  series: { name: "Dune", position: 1 },
  cover: "dune.jpg",
  editions: [
    {
      id: 11,
      format: "Hardcover",
      readingFormatId: 1,
      pages: 400,
      releaseYear: 1965,
      isbn13: "9780441013593",
      isbn10: "0441013597",
      publisher: "Ace",
      language: "en",
      usersReadCount: 1000,
    },
  ],
};

export const coreHardcoverScenario: HardcoverFixtureScenario = {
  username: "Reader",
  books: [minimalBookFixture, minimalManualFixture, duneFixture],
  userBooks: [],
};

/**
 * Two fixture accounts for the A→B journeys (exoshelf-8sfi.1) plus a third
 * clean account for the never-inherit journey (exoshelf-8sfi.2). Account A
 * (101, "Reader") holds a reading entry; account B (202, "Elsewhere") and
 * account C (203, "Third") are clean second and third Hardcover accounts.
 */
export const twoAccountScenario: HardcoverFixtureScenario = {
  books: [minimalBookFixture, minimalManualFixture, duneFixture],
  accounts: [
    {
      id: 101,
      username: "Reader",
      userBooks: [
        {
          id: 5001,
          bookId: minimalBookFixture.id,
          editionId: 1001,
          status: "reading",
          rating: 4,
          reads: [
            {
              id: 7001,
              editionId: 1001,
              progressPages: 30,
              startedAt: "2026-01-01",
            },
          ],
        },
      ],
    },
    { id: 202, username: "Elsewhere", userBooks: [] },
    { id: 203, username: "Third", userBooks: [] },
  ],
};

export const matchedLibraryScenario: HardcoverFixtureScenario = {
  username: "Reader",
  books: [minimalBookFixture, minimalManualFixture, duneFixture],
  userBooks: [
    {
      id: 5001,
      bookId: minimalBookFixture.id,
      editionId: 1001,
      status: "reading",
      rating: 4,
      reads: [
        {
          id: 7001,
          editionId: 1001,
          progressPages: 30,
          startedAt: "2026-01-01",
        },
      ],
    },
  ],
};
