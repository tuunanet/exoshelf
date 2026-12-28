import type { Page } from "../fixtures/electron-app.js";
import { mutationVariables, scratchDatabase } from "./hardcoverRebuild.js";
import { seededBookTitles } from "./fixtures.js";
import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";
import type { HardcoverFixtureScenario } from "../../tests/support/hardcover/fixtureState.js";
import {
  duneFixture,
  minimalBookFixture,
  minimalManualFixture,
} from "../../tests/support/hardcover/fixtureScenarios.js";
import { expect } from "@playwright/test";

/** Shared scenario and helpers for the Hardcover recovery apply specs. */

export const STAMP = "2026-01-01T00:00:00.000Z";
export const MISMATCH_BOOK_ID = 778;
export const FINISHED_BOOK_ID = 779;
export const FLAKY_BOOK_ID = 780;
export const MISSING_BOOK_ID = 781;

/** Book, matched edition and local percent per seeded library title. */
export const SEEDED: Array<{
  title: string;
  remoteId: number;
  editionId: number;
  pages: number;
  percent: number;
}> = [
  {
    title: seededBookTitles.epub,
    remoteId: minimalBookFixture.id,
    editionId: 1001,
    pages: 120,
    percent: 50,
  },
  {
    title: seededBookTitles.pdf,
    remoteId: minimalManualFixture.id,
    editionId: 2001,
    pages: 3,
    percent: 50,
  },
  {
    title: seededBookTitles.largePdf,
    remoteId: duneFixture.id,
    editionId: 11,
    pages: 400,
    percent: 60,
  },
  {
    title: seededBookTitles.mixedPdf,
    remoteId: MISMATCH_BOOK_ID,
    editionId: 11,
    pages: 400,
    percent: 50,
  },
  {
    title: seededBookTitles.smartPdf,
    remoteId: FINISHED_BOOK_ID,
    editionId: 11,
    pages: 400,
    percent: 100,
  },
  {
    title: seededBookTitles.densePdf,
    remoteId: FLAKY_BOOK_ID,
    editionId: 11,
    pages: 400,
    percent: 60,
  },
  {
    title: seededBookTitles.longTitlePdf,
    remoteId: MISSING_BOOK_ID,
    editionId: 11,
    pages: 400,
    percent: 30,
  },
];

const readerBooks: HardcoverFixtureScenario["userBooks"] = [
  // No reads yet: the status and one undated read are written together.
  { id: 5101, bookId: minimalBookFixture.id, editionId: 1001, status: null, reads: [] },
  {
    id: 5102,
    bookId: minimalManualFixture.id,
    editionId: 2001,
    status: "paused",
    reads: [{ id: 8001, editionId: 2001 }],
  },
  {
    id: 5103,
    bookId: duneFixture.id,
    editionId: 11,
    status: "reading",
    reads: [{ id: 8002, editionId: 11, progress: 0, progressPages: 0 }],
  },
  // The entry's edition disagrees with the match: never touched.
  {
    id: 5104,
    bookId: MISMATCH_BOOK_ID,
    editionId: 1999,
    status: "reading",
    reads: [],
  },
  // Finished books need a finish date ExoShelf does not have.
  { id: 5105, bookId: FINISHED_BOOK_ID, editionId: 11, status: "read", reads: [] },
  {
    id: 5106,
    bookId: FLAKY_BOOK_ID,
    editionId: 11,
    status: "reading",
    reads: [{ id: 8003, editionId: 11 }],
  },
];

export const applyScenario: HardcoverFixtureScenario = {
  books: [
    minimalBookFixture,
    minimalManualFixture,
    duneFixture,
    { ...duneFixture, id: MISMATCH_BOOK_ID, title: "Edition Drift" },
    { ...duneFixture, id: FINISHED_BOOK_ID, title: "Finished Long Ago" },
    { ...duneFixture, id: FLAKY_BOOK_ID, title: "Interrupted Write" },
    { ...duneFixture, id: MISSING_BOOK_ID, title: "Not On Hardcover Yet" },
  ],
  accounts: [{ id: 101, username: "Reader", userBooks: readerBooks }],
};

/** A second account whose rows no approved change may ever touch. */
export const twoAccountApplyScenario: HardcoverFixtureScenario = {
  ...applyScenario,
  accounts: [
    { id: 101, username: "Reader", userBooks: readerBooks },
    {
      id: 202,
      username: "Elsewhere",
      userBooks: [
        {
          id: 6101,
          bookId: minimalBookFixture.id,
          editionId: 1001,
          status: "reading",
          reads: [{ id: 9001, editionId: 1001, progressPages: 30, startedAt: "2026-01-01" }],
        },
        {
          id: 6102,
          bookId: duneFixture.id,
          editionId: 11,
          status: null,
          reads: [{ id: 9002, editionId: 11 }],
        },
      ],
    },
    { id: 203, username: "Third", userBooks: [] },
  ],
};

export interface LibraryBook {
  id: number;
  title: string;
  bookUid: string;
}

export interface FixtureRead {
  id: number;
  progress: number | null;
  progressPages: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export async function libraryBooks(page: Page): Promise<LibraryBook[]> {
  return (await page.evaluate(() => window.exoshelf!.invoke("list_books", {}))) as LibraryBook[];
}

/** The comparison lives under "Advanced" unless this device switched accounts. */
export async function openComparison(page: Page): Promise<void> {
  const open = page.getByTestId("hardcover-rebuild-open");
  if (!(await open.isVisible())) {
    await page.getByText("Advanced", { exact: true }).click();
  }
  await open.click();
}

function factsFor(editionId: number, pages: number, remoteId: number): string {
  return JSON.stringify({
    hardcoverBookId: remoteId,
    edition: { id: editionId, format: "Hardcover", pages },
    editions: [{ id: editionId, format: "Hardcover", pages }],
  });
}

export function seedEvidence(books: LibraryBook[]): void {
  const byTitle = new Map(books.map((book) => [book.title, book]));
  const db = scratchDatabase();
  const link = db.prepare(
    "INSERT INTO book_provider_links (book_uid, provider, remote_id, status, status_updated_at) VALUES (?, 'hardcover', ?, NULL, ?)",
  );
  const match = db.prepare(
    "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  );
  const progress = db.prepare(
    "INSERT INTO reading_progress (book_uid, progress_percent, updated_at) VALUES (?, ?, ?) ON CONFLICT(book_uid) DO UPDATE SET progress_percent = excluded.progress_percent, updated_at = excluded.updated_at",
  );
  for (const seed of SEEDED) {
    const book = byTitle.get(seed.title);
    if (!book) throw new Error(`seeded book not found: ${seed.title}`);
    link.run(book.bookUid, String(seed.remoteId), STAMP);
    match.run(
      book.bookUid,
      seed.editionId,
      factsFor(seed.editionId, seed.pages, seed.remoteId),
      STAMP,
    );
    progress.run(book.bookUid, seed.percent, STAMP);
  }
  const first = byTitle.get(seededBookTitles.epub);
  if (!first) throw new Error("seeded book not found");
  db.prepare(
    "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) VALUES (?, 'hardcover', 50, ?)",
  ).run(first.bookUid, STAMP);
  db.close();
}

/** A recorded future-only decision: apply must not change it. */
export function seedSyncChoice(): void {
  const db = scratchDatabase();
  const write = db.prepare(
    "INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  write.run("hardcover_sync_choice", "future_only");
  write.run("hardcover_sync_choice_account", "101");
  write.run("hardcover_sync_choice_at", STAMP);
  db.close();
}

export function readsOf(
  server: FixtureHardcoverServer,
  userBookId: number,
  accountId = 101,
): FixtureRead[] {
  const userBook = server.state
    .userBooksOf(accountId)
    .find((candidate) => candidate.id === userBookId);
  if (!userBook) throw new Error(`fixture entry not found: ${userBookId}`);
  return userBook.reads;
}

/** The approval's core promise: no read ExoShelf touched carries a date. */
export function expectUndated(reads: FixtureRead[]): void {
  for (const read of reads) {
    expect(read.startedAt).toBeNull();
    expect(read.finishedAt).toBeNull();
  }
}

/** No date may cross the wire except the explicit nulls of the clear step. */
export function expectNoDateValues(server: FixtureHardcoverServer): void {
  const mutations = mutationVariables(server);
  expect(mutations.join("\n")).not.toMatch(/(started_at|finished_at)":(?!null)/);
  expect(mutations.join("\n")).not.toMatch(/journal/);
}
