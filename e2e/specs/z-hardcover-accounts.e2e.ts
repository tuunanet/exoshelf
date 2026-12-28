import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "../fixtures/electron-app.js";
import { launchElectronApp } from "../fixtures/electron-app.js";
import { seededBookTitles } from "../setup/fixtures.js";
import {
  closeHardcoverSettings,
  enableHardcover,
  installFakeHardcoverBrowser,
  openHardcoverSettings,
  prepareHardcoverTest,
  signInHardcover,
  signOutHardcover,
} from "../setup/hardcover.js";
import { ensureLibrary, openBookDetail, waitForLibraryView } from "./helpers.js";
import {
  coreHardcoverScenario,
  minimalBookFixture,
  twoAccountScenario,
} from "../../tests/support/hardcover/fixtureScenarios.js";
import { closeRecoveryComparison } from "../setup/hardcoverRecovery.js";

interface LibraryBook {
  id: number;
  title: string;
  bookUid: string;
  isbn: string | null;
  author: string | null;
}

const minimalBookCard = `${seededBookTitles.epub} (EPUB)`;

async function libraryBooks(page: Page): Promise<LibraryBook[]> {
  return (await page.evaluate(() => window.exoshelf!.invoke("list_books", {}))) as LibraryBook[];
}

async function bookIdByTitle(page: Page, title: string): Promise<number> {
  const books = await libraryBooks(page);
  const book = books.find((candidate) => candidate.title === title);
  if (!book) throw new Error(`book not found: ${title}`);
  return book.id;
}

function bookUidByTitle(books: LibraryBook[], title: string): string {
  const book = books.find((candidate) => candidate.title === title);
  if (!book) throw new Error(`book not found: ${title}`);
  return book.bookUid;
}

/** Queue an outbound page turn without opening the reader: the same sidecar
 * write the open reader makes on every turn, with the 60-second quiet window
 * keeping it pending. */
async function queueProgress(page: Page, bookId: number, percent: number): Promise<void> {
  await page.evaluate(
    ({ id, value }) =>
      window.exoshelf!.invoke("save_reading_progress", {
        bookId: id,
        progress: { progressPercent: value },
      }),
    { id: bookId, value: percent },
  );
}

/** The device binding and prompt flag rows, for legacy-install journeys. */
function scratchDatabase(): DatabaseSync {
  const databasePath = process.env.TEST_DATABASE_PATH;
  if (!databasePath || !databasePath.includes("exoshelf-e2e-")) {
    throw new Error(
      "TEST_DATABASE_PATH must point at this run's scratch dir — refusing to touch anything else",
    );
  }
  return new DatabaseSync(databasePath);
}

function clearAccountBinding(db: DatabaseSync): void {
  db.prepare(
    "DELETE FROM sync_meta WHERE key IN ('hardcover_account_id', 'hardcover_verified_account_id', 'hardcover_legacy_prompt')",
  ).run();
}

/** The state old releases left behind: no device binding, a queued turn, and
 * optionally a cached entry with no owning account. */
function installLegacyState(bookUid: string, cachedEntry?: Record<string, unknown>): void {
  const db = scratchDatabase();
  clearAccountBinding(db);
  db.prepare(
    "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) VALUES (?1, 'hardcover', 42.0, '2026-01-01T00:00:00.000Z')",
  ).run(bookUid);
  if (cachedEntry !== undefined) {
    db.prepare(
      "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book) VALUES (?1, 'hardcover', 0, ?2)",
    ).run(bookUid, JSON.stringify(cachedEntry));
  }
  db.close();
}

test.describe("Hardcover account isolation", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, coreHardcoverScenario);
    if (hardcoverServer !== null) hardcoverServer.setExpiresIn(3600);
  });

  test("keeps continuity through a username rename: same id, no pause", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading");

    // The reader renames on the site; the stable id stays 101.
    await signOutHardcover(page);
    server.renameActive("RenamedReader");
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("RenamedReader", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);
    await expect(page.getByTestId("hardcover-legacy-prompt")).toHaveCount(0);
    await closeHardcoverSettings(page);

    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rating-value")).toHaveText("4 out of 5");
  });

  test("switching accounts pauses writes and holds the previous account's queue", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading", {
      timeout: 30000,
    });
    await ensureLibrary(page);

    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await queueProgress(page, bookId, 42);
    await ensureLibrary(page);

    // B signs in while A's turn is still in its quiet window.
    await signOutHardcover(page);
    server.switchAccount(202);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    await closeRecoveryComparison(page);

    const choice = page.getByTestId("hardcover-sync-choice");
    await expect(choice).toContainText("Automatic syncing is paused until you choose");
    await expect(page.getByTestId("hardcover-sync-destination")).toHaveText("Elsewhere (#202)");
    await expect(page.getByTestId("hardcover-legacy-prompt")).toHaveCount(0);
    await closeHardcoverSettings(page);

    // B never gets A's held turn, and A's entry never misclassifies B's library.
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("");
    await expect(page.getByTestId("hardcover-section-status-note")).toHaveCount(0);
    await queueProgress(page, bookId, 60);
    const mutationsBefore = server
      .graphqlBodies()
      .filter((body) => /\binsert_user_book\b|\buser_book_read\b/.test(body.query)).length;
    await page.waitForTimeout(2500);
    const mutationsAfter = server
      .graphqlBodies()
      .filter((body) => /\binsert_user_book\b|\buser_book_read\b/.test(body.query)).length;
    expect(mutationsAfter).toBe(mutationsBefore);
    expect(server.state.userBookForAccount(202, minimalBookFixture.id)).toBeNull();
    expect(server.state.userBooksOf(202)).toEqual([]);
    expect(
      server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
    ).toBe(30);
    await openHardcoverSettings(page);
    await expect(page.getByTestId("hardcover-sync-choice")).toContainText(
      "Automatic syncing is paused until you choose",
    );
    await signOutHardcover(page);
  });

  test("signing back into the same account resumes the held queue", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await queueProgress(page, bookId, 42);
    await ensureLibrary(page);

    await signOutHardcover(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);
    await closeHardcoverSettings(page);

    await expect
      .poll(
        () => server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
        { timeout: 30000 },
      )
      .toBe(50);
  });

  test("returns from B to A without sending anything to B", async ({ page, hardcoverServer }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await queueProgress(page, bookId, 42);
    await ensureLibrary(page);

    // A → B: hold, B queues its own turn, nothing is sent to anyone.
    await signOutHardcover(page);
    server.switchAccount(202);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    await closeRecoveryComparison(page);
    await expect(page.getByTestId("hardcover-sync-choice")).toBeVisible();
    await queueProgress(page, bookId, 60);
    await ensureLibrary(page);

    // B → A: the held queue, including the B-interval turn, drains to A only.
    await signOutHardcover(page);
    server.switchAccount(101);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);
    await closeHardcoverSettings(page);

    await expect
      .poll(
        () => server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
        { timeout: 30000 },
      )
      .toBe(72);
    expect(server.state.userBooksOf(202)).toEqual([]);
  });

  test("revocation that skips cache cleanup still hides the old account's data", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rating-value")).toHaveText("4 out of 5");

    // Revocation drops the sign-in without a cache-cleanup round-trip; A's cached entry stays.
    server.revoke();
    await ensureLibrary(page);
    await openBookDetail(page, minimalBookCard);
    await page.waitForTimeout(2000);
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
    await waitForLibraryView(page);
    await expect(page.getByTestId("hardcover-surface")).toHaveCount(0, { timeout: 30000 });
    await openHardcoverSettings(page);
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible({ timeout: 30000 });

    server.switchAccount(202);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    await closeRecoveryComparison(page);
    await closeHardcoverSettings(page);

    // B sees their own (empty) library, never A's cached rating or status.
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("");
    await expect(page.getByTestId("hardcover-section-status-note")).toHaveCount(0);
    await expect(page.getByTestId("hardcover-rating-value")).not.toHaveText("4 out of 5");
    await openHardcoverSettings(page);
    await signOutHardcover(page);
  });

  test("a legacy install asks once whether the signed-in account owns the held work", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const books = await libraryBooks(page);
    const bookUid = bookUidByTitle(books, seededBookTitles.epub);
    await signOutHardcover(page);
    // Legacy state: a queued turn and a cached entry with no owning account.
    installLegacyState(bookUid, { rating: 4, status: "reading", userBookId: 5001 });
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
    await waitForLibraryView(page);

    await openHardcoverSettings(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });

    const prompt = page.getByTestId("hardcover-legacy-prompt");
    await expect(prompt).toBeVisible({ timeout: 30000 });
    await prompt.getByTestId("hardcover-legacy-confirm").click();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);
    await closeHardcoverSettings(page);

    await expect
      .poll(
        () => server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
        { timeout: 30000 },
      )
      .toBe(50);

    // Exactly once: the next sign-in never asks again.
    await signOutHardcover(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });
    await expect(page.getByTestId("hardcover-legacy-prompt")).toHaveCount(0);
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);
    await signOutHardcover(page);
  });

  test("declining the legacy prompt keeps the work held without binding", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const books = await libraryBooks(page);
    const bookUid = bookUidByTitle(books, seededBookTitles.epub);
    await signOutHardcover(page);
    installLegacyState(bookUid);
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
    await waitForLibraryView(page);

    await openHardcoverSettings(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });

    const prompt = page.getByTestId("hardcover-legacy-prompt");
    await expect(prompt).toBeVisible({ timeout: 30000 });
    await prompt.getByTestId("hardcover-legacy-decline").click();
    await expect(prompt).toHaveCount(0);
    const hold = page.getByTestId("hardcover-hold");
    await expect(hold).toBeVisible();
    await expect(hold).toContainText("never sent automatically");
    await closeHardcoverSettings(page);

    // The held turn is never sent; held state survives sign-out/in.
    await page.waitForTimeout(2500);
    expect(
      server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
    ).toBe(30);
    await signOutHardcover(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });
    await expect(page.getByTestId("hardcover-hold")).toContainText("never sent automatically");
    await expect(page.getByTestId("hardcover-legacy-prompt")).toHaveCount(0);
    await signOutHardcover(page);
  });

  test("restarts with pending held work and resumes it for the verified owner", async ({
    page,
    hardcoverServer,
    electronApp,
  }) => {
    const server = hardcoverServer!;
    server.reset(twoAccountScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await queueProgress(page, bookId, 42);
    await ensureLibrary(page);

    await electronApp.close();
    const db = scratchDatabase();
    db.prepare(
      "INSERT INTO sync_meta (key, value) VALUES ('hardcover_account_id', '101') \
       ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run();
    db.prepare("DELETE FROM sync_meta WHERE key = 'hardcover_legacy_prompt'").run();
    db.close();
    const relaunched = await launchElectronApp({
      EXOSHELF_HARDCOVER_BASE_URL: server.baseUrl,
    });
    try {
      const restarted = await relaunched.firstWindow();
      await restarted.emulateMedia({ colorScheme: "light" });
      await expect(restarted.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
      await waitForLibraryView(restarted);
      await installFakeHardcoverBrowser(relaunched);

      await openHardcoverSettings(restarted);
      if ((await restarted.getByTestId("hardcover-sign-in").count()) > 0) {
        await enableHardcover(restarted);
        await restarted.getByTestId("hardcover-sign-in").click();
        await expect(restarted.getByTestId("hardcover-username")).toHaveText("Reader", {
          timeout: 30000,
        });
      } else {
        await enableHardcover(restarted);
        await expect(restarted.getByTestId("hardcover-username")).toHaveText("Reader", {
          timeout: 30000,
        });
      }
      await expect(restarted.getByTestId("hardcover-hold")).toHaveCount(0);
      await closeHardcoverSettings(restarted);

      await expect
        .poll(
          () =>
            server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
          { timeout: 30000 },
        )
        .toBe(50);
    } finally {
      await relaunched.close();
    }
  });
});
