import { DatabaseSync } from "node:sqlite";

import { expect, launchElectronApp, test, type Page } from "../fixtures/electron-app.js";
import {
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
  signOutHardcover,
} from "../setup/hardcover.js";
import { seededBookTitles } from "../setup/fixtures.js";
import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";
import type { HardcoverFixtureScenario } from "../../tests/support/hardcover/fixtureState.js";
import {
  duneFixture,
  minimalBookFixture,
  minimalManualFixture,
  twoAccountScenario,
} from "../../tests/support/hardcover/fixtureScenarios.js";

const FAILED_BOOK_ID = duneFixture.id;
const ZERO_BOOK_ID = 778;
const MATCH_ONLY_BOOK_ID = 779;
const REMOVED_BOOK_ID = 780;
const STAMP = "2026-01-01T00:00:00.000Z";

const scenario: HardcoverFixtureScenario = {
  books: [
    minimalBookFixture,
    minimalManualFixture,
    duneFixture,
    { ...duneFixture, id: ZERO_BOOK_ID, title: "Zero only" },
    { ...duneFixture, id: MATCH_ONLY_BOOK_ID, title: "Match only" },
    { ...duneFixture, id: REMOVED_BOOK_ID, title: "Deliberate removal" },
  ],
  accounts: [
    {
      id: 101,
      username: "Reader",
      userBooks: twoAccountScenario.accounts?.[0]?.userBooks ?? [],
    },
    {
      id: 202,
      username: "Elsewhere",
      userBooks: [
        {
          id: 5002,
          bookId: minimalManualFixture.id,
          editionId: 2001,
          status: null,
          rating: 4.5,
          reads: [
            {
              id: 7002,
              editionId: 2001,
              progress: 0,
              progressPages: 0,
              startedAt: null,
              finishedAt: null,
            },
          ],
        },
      ],
    },
    { id: 203, username: "Third", userBooks: [] },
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

function scratchDatabase(): DatabaseSync {
  const databasePath = process.env.TEST_DATABASE_PATH;
  if (!databasePath || !databasePath.includes("exoshelf-e2e-")) {
    throw new Error(
      "TEST_DATABASE_PATH must point at this run's scratch dir — refusing to touch anything else",
    );
  }
  return new DatabaseSync(databasePath);
}

function clearLocalEvidence(): void {
  const db = scratchDatabase();
  for (const table of [
    "provider_user_book_cache",
    "book_provider_pending_progress",
    "provider_match_cache",
    "provider_match_miss",
    "book_provider_links",
    "reading_progress",
  ]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare(
    "DELETE FROM sync_meta WHERE key IN ('hardcover_account_id', 'hardcover_verified_account_id', 'hardcover_legacy_prompt', 'hardcover_sync_choice_account', 'hardcover_sync_choice', 'hardcover_sync_choice_at')",
  ).run();
  db.close();
}

function deviceBinding(): number | null {
  const db = scratchDatabase();
  const row = db.prepare("SELECT value FROM sync_meta WHERE key = 'hardcover_account_id'").get() as
    | { value: string }
    | undefined;
  db.close();
  return row === undefined ? null : Number(row.value);
}

function setDeviceBinding(accountId: number | null): void {
  const db = scratchDatabase();
  if (accountId === null) {
    db.prepare("DELETE FROM sync_meta WHERE key = 'hardcover_account_id'").run();
  } else {
    db.prepare(
      "INSERT INTO sync_meta (key, value) VALUES ('hardcover_account_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(accountId));
  }
  db.close();
}

function repointEvidence(bookUid: string, remoteId: number): void {
  const db = scratchDatabase();
  db.prepare(
    "UPDATE book_provider_links SET remote_id = ? WHERE book_uid = ? AND provider = 'hardcover'",
  ).run(String(remoteId), bookUid);
  db.prepare(
    "UPDATE provider_match_cache SET facts = ?, edition_id = 11 WHERE book_uid = ? AND provider = 'hardcover'",
  ).run(JSON.stringify({ hardcoverBookId: remoteId }), bookUid);
  db.prepare(
    "DELETE FROM provider_user_book_cache WHERE book_uid = ? AND provider = 'hardcover'",
  ).run(bookUid);
  db.close();
}

function cachedEntryCount(bookUid: string): number {
  const db = scratchDatabase();
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM provider_user_book_cache WHERE book_uid = ? AND provider = 'hardcover'",
    )
    .get(bookUid) as { count: number };
  db.close();
  return row.count;
}

function seedEvidence(books: LibraryBook[]): void {
  const byTitle = new Map(books.map((book) => [book.title, book]));
  const book = (title: string): LibraryBook => {
    const found = byTitle.get(title);
    if (!found) throw new Error(`seeded book not found: ${title}`);
    return found;
  };
  const db = scratchDatabase();
  const link = db.prepare(
    "INSERT INTO book_provider_links (book_uid, provider, remote_id, status, status_updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  );
  const match = db.prepare(
    "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  );
  const progress = db.prepare(
    "INSERT INTO reading_progress (book_uid, progress_percent, updated_at) VALUES (?, ?, ?) ON CONFLICT(book_uid) DO UPDATE SET progress_percent = excluded.progress_percent, updated_at = excluded.updated_at",
  );
  const cache = db.prepare(
    "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book, updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  );
  const seed = (
    title: string,
    remoteId: number,
    editionId: number,
    percent: number | null,
    status: string | null = null,
  ) => {
    const uid = book(title).bookUid;
    link.run(uid, String(remoteId), status, status === null ? null : STAMP);
    match.run(uid, editionId, JSON.stringify({ hardcoverBookId: remoteId }), STAMP);
    if (percent !== null) progress.run(uid, percent, STAMP);
  };

  seed(seededBookTitles.epub, minimalBookFixture.id, 1001, 60, "dropped");
  cache.run(
    book(seededBookTitles.epub).bookUid,
    101,
    JSON.stringify({
      hardcoverBookId: minimalBookFixture.id,
      status: "Did Not Finish",
      userBookId: 9001,
    }),
    STAMP,
  );
  db.prepare(
    "INSERT INTO book_provider_pending_progress (book_uid, provider, progress_percent, queued_at) VALUES (?, 'hardcover', 60, ?)",
  ).run(book(seededBookTitles.epub).bookUid, STAMP);

  seed(seededBookTitles.pdf, minimalManualFixture.id, 2001, 25);
  seed(seededBookTitles.largePdf, FAILED_BOOK_ID, 11, 80);
  seed(seededBookTitles.mixedPdf, ZERO_BOOK_ID, 11, 0);
  match.run(
    book(seededBookTitles.smartPdf).bookUid,
    11,
    JSON.stringify({ hardcoverBookId: MATCH_ONLY_BOOK_ID }),
    STAMP,
  );
  seed(seededBookTitles.densePdf, REMOVED_BOOK_ID, 11, 50);
  cache.run(
    book(seededBookTitles.densePdf).bookUid,
    202,
    JSON.stringify({ hardcoverBookId: REMOVED_BOOK_ID, removedOnSite: true }),
    STAMP,
  );
  db.close();
}

function localSnapshot(): string {
  const db = scratchDatabase();
  const tables: Record<string, string> = {
    reading_progress: "SELECT * FROM reading_progress ORDER BY book_uid",
    book_provider_links: "SELECT * FROM book_provider_links ORDER BY book_uid, provider",
    book_edition_links: "SELECT * FROM book_edition_links ORDER BY book_uid_a, book_uid_b",
    book_provider_pending_progress:
      "SELECT * FROM book_provider_pending_progress ORDER BY book_uid, provider",
    provider_match_cache: "SELECT * FROM provider_match_cache ORDER BY book_uid, provider",
    provider_match_miss: "SELECT * FROM provider_match_miss ORDER BY book_uid, provider",
    provider_user_book_cache:
      "SELECT * FROM provider_user_book_cache ORDER BY book_uid, provider, account_id",
    sync_meta: "SELECT * FROM sync_meta ORDER BY key",
    sync_dirty: "SELECT * FROM sync_dirty ORDER BY rowid",
  };
  const snapshot = Object.fromEntries(
    Object.entries(tables).map(([table, sql]) => [table, db.prepare(sql).all()]),
  );
  db.close();
  return JSON.stringify(snapshot);
}

function remoteSnapshot(server: FixtureHardcoverServer): string {
  return JSON.stringify({
    a: server.state.userBooksOf(101),
    b: server.state.userBooksOf(202),
    c: server.state.userBooksOf(203),
  });
}

function mutationCount(server: FixtureHardcoverServer): number {
  return server.graphqlBodies().filter((body) => /^\s*mutation\s+\w+/.test(body.query)).length;
}

async function signInDestination(page: Page, server: FixtureHardcoverServer): Promise<void> {
  await signInHardcover(page, "Reader");
  await signOutHardcover(page);
  server.switchAccount(202);
  await page.getByTestId("hardcover-sign-in").click();
  await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
    timeout: 30000,
  });
  seedEvidence(await libraryBooks(page));
  server.clearRequests();
}

test.describe("Hardcover rebuild preview (exoshelf-8sfi.3)", () => {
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
    await signInDestination(page, hardcoverServer!);
  });

  test.afterEach(() => {
    setDeviceBinding(bindingBeforeTest);
  });

  test("previews mixed evidence and cancels with zero mutations", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.failNextOperation("RebuildDestination", FAILED_BOOK_ID);
    const localBefore = localSnapshot();
    const remoteBefore = remoteSnapshot(server);

    await page.getByTestId("hardcover-rebuild-open").click();
    await expect(page.getByTestId("hardcover-rebuild-readonly")).toHaveText(
      "This preview is read-only and does not rebuild anything.",
    );
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Destination: Elsewhere (#202)",
      { timeout: 30000 },
    );
    // Centered modal contract: the preview panel sits at the viewport center.
    const viewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    const dialogBox = await page.getByTestId("hardcover-rebuild-dialog").boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(Math.abs(dialogBox!.x + dialogBox!.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(
      8,
    );
    expect(
      Math.abs(dialogBox!.y + dialogBox!.height / 2 - viewport.height / 2),
    ).toBeLessThanOrEqual(8);
    const totals = page.getByTestId("hardcover-rebuild-totals");
    await expect(totals).toContainText("Add missing entries: 1");
    await expect(totals).toContainText("Fill blank statuses: 1");
    await expect(totals).toContainText("Excluded records: 4");
    await expect(totals).toContainText("Exceptions: 3");
    await expect(
      page.getByText("Suggested status: Currently Reading", { exact: true }),
    ).toHaveCount(2);
    await expect(page.getByText(/Cached status Did Not Finish from account #101/)).toBeVisible();
    await expect(page.getByText("Preserved: position: 0 pages", { exact: true })).toBeVisible();
    await expect(page.getByText("Preserved: rating: 4.5", { exact: true })).toBeVisible();
    await expect(page.getByText("Blank fields: Status", { exact: true })).toBeVisible();
    await expect(
      page.getByText(/Pending local progress 60% was not used or acknowledged/),
    ).toBeVisible();
    await expect(page.getByText(/Destination lookup failed:/)).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Preview exceptions" })
        .getByText(/remembered destination entry or removal marker/),
    ).toBeVisible();
    await expect(page.getByText(/date-neutral status or read behavior/)).toBeHidden();
    await expect(page.getByText(/Ratings, reviews, lists, and historical reads/)).toBeHidden();
    await page.getByText("Limitations and safety notes").click();
    await expect(page.getByText(/date-neutral status or read behavior/)).toBeVisible();
    await expect(page.getByText(/Ratings, reviews, lists, and historical reads/)).toBeVisible();
    await expect(page.getByRole("button", { name: /apply/i })).toHaveCount(0);

    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    await page.waitForTimeout(250);

    expect(mutationCount(server)).toBe(0);
    expect(remoteSnapshot(server)).toBe(remoteBefore);
    expect(localSnapshot()).toBe(localBefore);

    const pdf = (await libraryBooks(page)).find((book) => book.title === seededBookTitles.pdf);
    if (!pdf) throw new Error("seeded manual book not found");
    const releaseRead = server.delayOperation("ReaderUserBook", minimalManualFixture.id);
    const pendingRead = page.evaluate(
      async ({ bookUid, hardcoverBookId }) => {
        const bridge = window.exoshelf as unknown as {
          hardcoverReadUserBook: (request: {
            bookUid: string;
            hardcoverBookId: number;
          }) => Promise<unknown>;
        };
        try {
          await bridge.hardcoverReadUserBook({ bookUid, hardcoverBookId });
          return "resolved";
        } catch {
          return "rejected";
        }
      },
      { bookUid: pdf.bookUid, hardcoverBookId: minimalManualFixture.id },
    );
    await expect
      .poll(() => server.graphqlBodies("ReaderUserBook").length, { timeout: 30000 })
      .toBeGreaterThan(0);
    repointEvidence(pdf.bookUid, 999999);
    releaseRead();
    await expect(pendingRead).resolves.toBe("rejected");
    expect(cachedEntryCount(pdf.bookUid)).toBe(0);
    expect(mutationCount(server)).toBe(0);
  });

  test("preview and cancel leave an owned pending progress row untouched", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    setDeviceBinding(202);
    server.clearRequests();
    const localBefore = localSnapshot();
    const remoteBefore = remoteSnapshot(server);

    await page.getByTestId("hardcover-rebuild-open").click();
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Destination: Elsewhere (#202)",
      { timeout: 30000 },
    );
    await expect(
      page.getByText(/Pending local progress 60% was not used or acknowledged/),
    ).toBeVisible();
    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    await page.waitForTimeout(250);

    expect(mutationCount(server)).toBe(0);
    expect(remoteSnapshot(server)).toBe(remoteBefore);
    expect(localSnapshot()).toBe(localBefore);
  });

  test("keeps settings inert behind the preview modal and serves the next account after close", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const releaseLookup = server.delayOperation("RebuildDestination");
    await page.getByTestId("hardcover-rebuild-open").click();
    await expect
      .poll(() => server.graphqlBodies("RebuildDestination").length, { timeout: 30000 })
      .toBeGreaterThan(0);

    // The preview is a modal above settings: Radix marks the settings surface
    // aria-hidden while it is open and restores it on close. (Body pointer
    // events are already inert because the settings window is itself a modal.)
    const settingsMarkedHidden = () =>
      page.evaluate(() => {
        const settings = document.querySelector('[data-testid="hardcover-settings"]');
        return settings?.closest('[aria-hidden="true"]') !== null;
      });
    expect(await settingsMarkedHidden()).toBe(true);
    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    releaseLookup();
    await expect.poll(settingsMarkedHidden).toBe(false);
    await expect(page.getByTestId("hardcover-sign-out")).toBeVisible();
    await page.waitForTimeout(300);
    // Cancel drops the preview; in-flight read-only lookups finish and are
    // discarded, so no preview reappears and no mutations land.
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    expect(mutationCount(server)).toBe(0);

    await page.getByTestId("hardcover-sign-out").click();
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
    server.switchAccount(203);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Third", {
      timeout: 30000,
    });
    await page.getByTestId("hardcover-rebuild-open").click();
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Destination: Third (#203)",
      { timeout: 30000 },
    );
    await page.getByTestId("hardcover-rebuild-close").click();
    expect(mutationCount(server)).toBe(0);
  });

  test("delayed restart preview preserves the owned queue through the public API", async ({
    hardcoverServer,
    electronApp,
  }) => {
    const server = hardcoverServer!;
    setDeviceBinding(202);
    server.clearRequests();
    const localBefore = localSnapshot();
    const remoteBefore = remoteSnapshot(server);
    await electronApp.close();

    const releaseStartupProbe = server.delayOperation("Me");
    const relaunched = await launchElectronApp({
      EXOSHELF_HARDCOVER_BASE_URL: server.baseUrl,
    });
    const restarted = await relaunched.firstWindow();
    try {
      await expect
        .poll(() =>
          server
            .requestsFor("/v1/graphql")
            .filter((request) => request.body.includes("me") && request.body.includes("username")),
        )
        .toHaveLength(1);

      const result = await restarted.evaluate(async () => {
        const bridge = window.exoshelf!;
        const preview = await bridge.hardcoverRebuildPreview({});
        const cancel = await bridge.hardcoverRebuildCancel({ previewId: preview.previewId });
        return { destination: preview.destination, cancel };
      });
      expect(result).toEqual({
        destination: { accountId: 202, username: "Elsewhere" },
        cancel: "cancelled",
      });
      await restarted.waitForTimeout(250);

      expect(mutationCount(server)).toBe(0);
      expect(remoteSnapshot(server)).toBe(remoteBefore);
      expect(localSnapshot()).toBe(localBefore);
    } finally {
      releaseStartupProbe();
      await relaunched.close();
    }
  });
});
