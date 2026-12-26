import { expect, test, type Page } from "../fixtures/electron-app.js";
import {
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
} from "../setup/hardcover.js";
import {
  clearLocalEvidence,
  deviceBinding,
  localSnapshot,
  mutationCount,
  mutationVariables,
  scratchDatabase,
  setDeviceBinding,
} from "../setup/hardcoverRebuild.js";
import { seededBookTitles } from "../setup/fixtures.js";
import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";
import type { HardcoverFixtureScenario } from "../../tests/support/hardcover/fixtureState.js";
import {
  duneFixture,
  minimalBookFixture,
  minimalManualFixture,
} from "../../tests/support/hardcover/fixtureScenarios.js";

const STAMP = "2026-01-01T00:00:00.000Z";
const MISMATCH_BOOK_ID = 778;
const FINISHED_BOOK_ID = 779;
const FLAKY_BOOK_ID = 780;
const MISSING_BOOK_ID = 781;

/** Book, matched edition and local percent per seeded library title. */
const SEEDED: Array<{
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

const scenario: HardcoverFixtureScenario = {
  books: [
    minimalBookFixture,
    minimalManualFixture,
    duneFixture,
    { ...duneFixture, id: MISMATCH_BOOK_ID, title: "Edition Drift" },
    { ...duneFixture, id: FINISHED_BOOK_ID, title: "Finished Long Ago" },
    { ...duneFixture, id: FLAKY_BOOK_ID, title: "Interrupted Write" },
    { ...duneFixture, id: MISSING_BOOK_ID, title: "Not On Hardcover Yet" },
  ],
  accounts: [
    {
      id: 101,
      username: "Reader",
      userBooks: [
        // No reads yet: one undated read gets inserted; the blank session is filled in place.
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
      ],
    },
  ],
};

interface LibraryBook {
  id: number;
  title: string;
  bookUid: string;
}

async function libraryBooks(page: Page): Promise<LibraryBook[]> {
  return (await page.evaluate(() => window.exoshelf!.invoke("list_books", {}))) as LibraryBook[];
}

/** The comparison lives under "Advanced" unless this device switched accounts. */
async function openComparison(page: Page): Promise<void> {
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

function seedEvidence(books: LibraryBook[]): void {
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
function seedSyncChoice(): void {
  const db = scratchDatabase();
  const write = db.prepare(
    "INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  write.run("hardcover_sync_choice", "future_only");
  write.run("hardcover_sync_choice_account", "101");
  write.run("hardcover_sync_choice_at", STAMP);
  db.close();
}

function readsOf(server: FixtureHardcoverServer, userBookId: number) {
  const userBook = server.state.userBooksOf(101).find((candidate) => candidate.id === userBookId);
  if (!userBook) throw new Error(`fixture entry not found: ${userBookId}`);
  return userBook.reads;
}

test.describe("Hardcover recovery apply (exoshelf-8sfi.5)", () => {
  let bindingBeforeSuite: number | null | undefined;
  let bindingBeforeTest: number | null;

  test.afterAll(() => {
    expect(deviceBinding()).toBe(bindingBeforeSuite);
  });

  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, scenario);
    const currentBinding = deviceBinding();
    if (bindingBeforeSuite === undefined) bindingBeforeSuite = currentBinding;
    bindingBeforeTest = currentBinding;
    hardcoverServer?.setExpiresIn(3600);
    clearLocalEvidence();
    await signInHardcover(page, "Reader");
    seedEvidence(await libraryBooks(page));
    seedSyncChoice();
    hardcoverServer!.clearRequests();
  });

  test.afterEach(() => {
    setDeviceBinding(bindingBeforeTest);
  });

  test("fills blank positions and preserves zero, dates, history and consent", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshot();

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    const totals = page.getByTestId("hardcover-rebuild-totals");
    await expect(totals).toContainText("Missing positions: 3");
    await expect(totals).toContainText("Suggested additions: 1");
    await expect(totals).toContainText("Unchanged: 5");
    await expect(page.getByText("Suggested position: page 60")).toBeVisible();
    await expect(page.getByText("Suggested position: page 2", { exact: true })).toBeVisible();
    await expect(page.getByText("Suggested position: page 240")).toBeVisible();
    await expect(page.getByText(/Hardcover has a different edition of this book/)).toBeVisible();
    await expect(page.getByText(/finishing date/)).toBeVisible();
    await expect(page.getByText(/needs to be on Hardcover/)).toBeVisible();
    await expect(page.getByText("On Hardcover: position: 0 pages", { exact: true })).toBeVisible();
    await expect(page.getByText("Suggested position: page 0")).toHaveCount(0);
    await expect(page.getByText(/still waiting to sync/)).toBeVisible();

    await page.getByTestId("hardcover-rebuild-apply").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 3", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");
    await expect(page.getByText("The position was filled on Hardcover.")).toHaveCount(3);

    // One new undated read, two filled blanks, explicit zero preserved.
    expect(readsOf(server, 5101)).toEqual([
      expect.objectContaining({
        progress: null,
        progressPages: 60,
        startedAt: null,
        finishedAt: null,
      }),
    ]);
    expect(readsOf(server, 5102)).toEqual([
      expect.objectContaining({ id: 8001, progressPages: 2, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5103)).toEqual([
      expect.objectContaining({ id: 8002, progressPages: 0, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: 240, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5104)).toEqual([]);
    expect(readsOf(server, 5105)).toEqual([]);
    expect(
      server.state.userBooksOf(101).some((userBook) => userBook.bookId === MISSING_BOOK_ID),
    ).toBe(false);

    // No fabricated history: no date ever crossed the wire as input.
    const mutations = mutationVariables(server);
    expect(mutations).toHaveLength(4);
    expect(mutations.join("\n")).not.toMatch(/started_at|finished_at/);
    // Local evidence, the pending queue and the sync consent stay untouched.
    expect(localSnapshot()).toBe(localBefore);
  });

  test("retries only the approved remainder after a partial failure", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshot();
    // Fails the fill of read 7000 (fresh insert id); the insert itself lands.
    server.failNextOperation("UpdateUserBookRead", 7000);

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await page.getByTestId("hardcover-rebuild-apply").click();

    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 2", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 1");
    await expect(page.getByText("Hardcover couldn’t save this position.")).toBeVisible();
    expect(readsOf(server, 5101)).toEqual([
      expect.objectContaining({ progressPages: null, startedAt: null, finishedAt: null }),
    ]);
    const afterFirst = mutationCount(server);

    await page.getByTestId("hardcover-rebuild-retry").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 3", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");

    // Exactly one write retries the gap; nothing duplicates the lost insert.
    expect(mutationCount(server) - afterFirst).toBe(1);
    expect(readsOf(server, 5101)).toEqual([
      expect.objectContaining({
        progressPages: 60,
        startedAt: null,
        finishedAt: null,
      }),
    ]);
    expect(readsOf(server, 5102)).toHaveLength(1);
    expect(readsOf(server, 5106)).toHaveLength(1);
    expect(mutationVariables(server).join("\n")).not.toMatch(/started_at|finished_at/);
    expect(localSnapshot()).toBe(localBefore);
  });

  test("skips a book that changed on Hardcover and keeps a second run quiet", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );

    // Someone saves a position on Hardcover between the comparison and the approval.
    const live = server.state.userBookForAccount(101, FLAKY_BOOK_ID);
    if (!live?.reads[0]) throw new Error("fixture read not found");
    live.reads[0].progressPages = 999;

    await page.getByTestId("hardcover-rebuild-apply").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 2", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Skipped: 1");
    await expect(page.getByText("This book changed since the comparison.")).toBeVisible();
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: 999 }),
    ]);
    expect(mutationVariables(server).join("\n")).not.toMatch(/"id":8003/);

    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    const afterFirstRun = mutationCount(server);

    // A second comparison finds nothing left to fill and offers no apply action.
    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-rebuild-totals")).toContainText(
      "Missing positions: 0",
    );
    await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
    await page.getByTestId("hardcover-rebuild-close").click();
    expect(mutationCount(server)).toBe(afterFirstRun);
  });
});
