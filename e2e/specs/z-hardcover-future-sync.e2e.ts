import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "../fixtures/electron-app.js";
import { launchElectronApp } from "../fixtures/electron-app.js";
import { seededBookTitles } from "../setup/fixtures.js";
import {
  chooseFutureOnlySync,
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
  minimalBookFixture,
  twoAccountScenario,
} from "../../tests/support/hardcover/fixtureScenarios.js";
import { closeRecoveryComparison } from "../setup/hardcoverRecovery.js";
import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";

const minimalBookCard = `${seededBookTitles.epub} (EPUB)`;

interface LibraryBook {
  id: number;
  title: string;
}

async function bookIdByTitle(page: Page, title: string): Promise<number> {
  const books = (await page.evaluate(() =>
    window.exoshelf!.invoke("list_books", {}),
  )) as LibraryBook[];
  const book = books.find((candidate) => candidate.title === title);
  if (!book) throw new Error(`book not found: ${title}`);
  return book.id;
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

function scratchDatabase(): DatabaseSync {
  const databasePath = process.env.TEST_DATABASE_PATH;
  if (!databasePath || !databasePath.includes("exoshelf-e2e-")) {
    throw new Error(
      "TEST_DATABASE_PATH must point at this run's scratch dir — refusing to touch anything else",
    );
  }
  return new DatabaseSync(databasePath);
}

/** Decide-from-scratch state: a previous journey's recorded choice must never
 * make this journey's account look already-decided. */
function clearSyncChoice(): void {
  const db = scratchDatabase();
  db.prepare(
    "DELETE FROM sync_meta WHERE key IN ('hardcover_sync_choice_account', 'hardcover_sync_choice', 'hardcover_sync_choice_at')",
  ).run();
  db.close();
}

/** The remote library writes the fixture recorded: first shelves and reads.
 * A constant count over a window proves nothing reached the destination. */
function shelfWriteCount(server: FixtureHardcoverServer): number {
  return server
    .graphqlBodies()
    .filter((body) => /\binsert_user_book\b|\buser_book_read\b/.test(body.query)).length;
}

/** Open the reader and close it again: `reader-closed` gives the queued turn
 * its immediate-send window, so a journey never waits out the quiet period. */
async function flushThroughReader(page: Page): Promise<void> {
  await openBookDetail(page, minimalBookCard);
  await page.getByTestId("detail-continue").click();
  await expect(page.getByTestId("reader-view")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("reader-back").click();
  await expect(page.getByTestId("library-view")).toBeVisible({ timeout: 30000 });
}

/** Sign in as A (101), seed the match and a held pre-consent turn, then sign
 * in as B (202) without deciding. Returns the book id for queueing. */
async function holdTurnAsAThenSignInB(page: Page, server: FixtureHardcoverServer): Promise<number> {
  await signInHardcover(page);
  await closeHardcoverSettings(page);
  await openBookDetail(page, minimalBookCard);
  await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
  const bookId = await bookIdByTitle(page, seededBookTitles.epub);
  await queueProgress(page, bookId, 42);
  await ensureLibrary(page);

  await signOutHardcover(page);
  server.switchAccount(202);
  await enableHardcover(page);
  await page.getByTestId("hardcover-sign-in").click();
  await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
    timeout: 30000,
  });
  await closeRecoveryComparison(page);
  return bookId;
}

test.describe("Hardcover future-only sync (exoshelf-8sfi.2)", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, twoAccountScenario);
    if (hardcoverServer !== null) hardcoverServer.setExpiresIn(3600);
    clearSyncChoice();
  });

  test("pauses reading after an account change until the reader picks", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await holdTurnAsAThenSignInB(page, server);

    // Both choices, the verified destination, and no silent default: the
    // pause is the safety state, and neither button is marked as chosen.
    const section = page.getByTestId("hardcover-sync-choice");
    await expect(section).toContainText("Automatic syncing is paused until you choose");
    await expect(page.getByTestId("hardcover-sync-destination")).toHaveText("Elsewhere (#202)");
    await expect(page.getByTestId("hardcover-sync-future")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(page.getByTestId("hardcover-sync-pause")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("hardcover-hold")).toHaveCount(0);

    const mutationsBefore = shelfWriteCount(server);
    await page.waitForTimeout(2500);
    expect(shelfWriteCount(server)).toBe(mutationsBefore);
    expect(server.state.userBooksOf(202)).toEqual([]);
    expect(
      server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
    ).toBe(30);
  });

  test("opting into future-only sync sends the first new progress write and no backlog", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const bookId = await holdTurnAsAThenSignInB(page, server);
    await chooseFutureOnlySync(page);

    // The consent cutoff holds the pre-consent turn: nothing reaches B.
    await closeHardcoverSettings(page);
    const mutationsBefore = shelfWriteCount(server);
    await page.waitForTimeout(2500);
    expect(shelfWriteCount(server)).toBe(mutationsBefore);
    expect(server.state.userBooksOf(202)).toEqual([]);

    // The first post-consent turn is the first thing B ever receives.
    await queueProgress(page, bookId, 60);
    await flushThroughReader(page);
    await expect
      .poll(
        () => server.state.userBookForAccount(202, minimalBookFixture.id)?.reads[0]?.progressPages,
        { timeout: 30000 },
      )
      .toBe(72);
    expect(server.state.userBookForAccount(202, minimalBookFixture.id)?.statusId).toBe(2);
    expect(
      server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
    ).toBe(30);
    const firstShelves = server
      .graphqlBodies()
      .filter((body) => /\binsert_user_book\b/.test(body.query)).length;
    expect(firstShelves).toBe(1);
  });

  test("the same account reconnecting keeps its decision", async ({ page, hardcoverServer }) => {
    const server = hardcoverServer!;
    const bookId = await holdTurnAsAThenSignInB(page, server);
    await chooseFutureOnlySync(page);

    await signOutHardcover(page);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    await expect(page.getByTestId("hardcover-sync-state")).toHaveText("Future-only sync is on.");
    await expect(page.getByTestId("hardcover-legacy-prompt")).toHaveCount(0);
    await closeHardcoverSettings(page);

    await queueProgress(page, bookId, 60);
    await flushThroughReader(page);
    await expect
      .poll(
        () => server.state.userBookForAccount(202, minimalBookFixture.id)?.reads[0]?.progressPages,
        { timeout: 30000 },
      )
      .toBe(72);
  });

  test("a new account never inherits the previous account's decision", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await holdTurnAsAThenSignInB(page, server);
    await chooseFutureOnlySync(page);

    await signOutHardcover(page);
    server.switchAccount(203);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Third", {
      timeout: 30000,
    });
    await closeRecoveryComparison(page);

    // The decision stayed with 202: C is asked from scratch.
    const section = page.getByTestId("hardcover-sync-choice");
    await expect(section).toContainText("Automatic syncing is paused until you choose");
    await expect(page.getByTestId("hardcover-sync-destination")).toHaveText("Third (#203)");
    await expect(page.getByTestId("hardcover-sync-future")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(page.getByTestId("hardcover-sync-pause")).toHaveAttribute("aria-pressed", "false");

    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await queueProgress(page, bookId, 70);
    await page.waitForTimeout(2500);
    expect(server.state.userBooksOf(203)).toEqual([]);
    expect(
      server.state.userBookForAccount(202, minimalBookFixture.id)?.reads[0]?.progressPages,
    ).toBeUndefined();
  });

  test("restart keeps the decision and still refuses the pre-consent backlog", async ({
    page,
    hardcoverServer,
    electronApp,
  }) => {
    const server = hardcoverServer!;
    const bookId = await holdTurnAsAThenSignInB(page, server);
    await chooseFutureOnlySync(page);

    await electronApp.close();
    const relaunched = await launchElectronApp({
      EXOSHELF_HARDCOVER_BASE_URL: server.baseUrl,
    });
    try {
      const restarted = await relaunched.firstWindow();
      await restarted.emulateMedia({ colorScheme: "light" });
      await installFakeHardcoverBrowser(relaunched);
      await expect(restarted.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
      await waitForLibraryView(restarted);

      await expect(restarted.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
      await expect(restarted.getByTestId("settings-window")).toHaveCount(0);
      await openHardcoverSettings(restarted);
      await expect(restarted.getByTestId("hardcover-settings")).toBeVisible();
      if ((await restarted.getByTestId("hardcover-enabled").isChecked()) === false) {
        await enableHardcover(restarted);
      }
      await expect(restarted.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
        timeout: 30000,
      });
      await expect(restarted.getByTestId("hardcover-sync-state")).toHaveText(
        "Future-only sync is on.",
      );
      await closeHardcoverSettings(restarted);

      await openBookDetail(restarted, minimalBookCard);
      await queueProgress(restarted, bookId, 65);
      await ensureLibrary(restarted);
      await flushThroughReader(restarted);

      await expect
        .poll(
          () =>
            server.state.userBookForAccount(202, minimalBookFixture.id)?.reads[0]?.progressPages,
          { timeout: 30000 },
        )
        .toBe(78);
      expect(
        server.state.userBookForAccount(101, minimalBookFixture.id)?.reads[0]?.progressPages,
      ).toBe(30);
    } finally {
      await relaunched.close();
    }
  });
});
