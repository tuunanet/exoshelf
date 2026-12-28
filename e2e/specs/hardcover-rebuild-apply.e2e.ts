import { expect, test } from "../fixtures/electron-app.js";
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
import {
  applyScenario,
  expectNoDateValues,
  expectUndated,
  FLAKY_BOOK_ID,
  libraryBooks,
  MISSING_BOOK_ID,
  MISMATCH_BOOK_ID,
  openComparison,
  readsOf,
  seedEvidence,
  seedSyncChoice,
  STAMP,
} from "../setup/hardcoverRebuildApply.js";

test.describe("Hardcover recovery apply (exoshelf-8sfi.4/.5)", () => {
  let bindingBeforeSuite: number | null | undefined;
  let bindingBeforeTest: number | null;

  test.afterAll(() => {
    expect(deviceBinding()).toBe(bindingBeforeSuite);
  });

  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, applyScenario);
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

  test("applies one approval across entries, statuses and positions without fabricating history", async ({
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
    await expect(totals).toContainText("Suggested additions: 1");
    await expect(totals).toContainText("Missing statuses: 1");
    await expect(totals).toContainText("Missing positions: 4");
    await expect(totals).toContainText("Unchanged: 5");
    await expect(page.getByText("Suggested status: Currently Reading")).toHaveCount(2);
    await expect(page.getByText("Suggested position: page 60")).toBeVisible();
    await expect(page.getByText("Suggested position: page 120")).toBeVisible();
    const unchanged = page.getByTestId("hardcover-rebuild-unchanged");
    await expect(unchanged).not.toHaveAttribute("open", "");
    await unchanged.locator("summary").click();
    await expect(page.getByText("Suggested position: page 2", { exact: true })).toBeVisible();
    await expect(page.getByText("Suggested position: page 240")).toBeVisible();
    await expect(page.getByText("On Hardcover: position: 0 pages", { exact: true })).toBeVisible();
    await expect(page.getByText("Suggested position: page 0")).toHaveCount(0);
    await expect(page.getByText(/still waiting to sync/)).toBeVisible();

    // The approval discloses the write-then-clear policy before Apply.
    await expect(page.getByTestId("hardcover-rebuild-date-note")).toHaveText(
      "Statuses are restored without reading dates. Hardcover briefly records the change and ExoShelf clears the dates right after.",
    );

    await page.getByTestId("hardcover-rebuild-apply").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 6", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Skipped: 0");

    const created = server.state.userBooksOf(101).find((row) => row.bookId === MISSING_BOOK_ID);
    expect(created).toMatchObject({ editionId: 11, statusId: 2 });
    const createdReads = created?.reads ?? [];
    expect(createdReads).toHaveLength(1);
    expect(createdReads[0]).toMatchObject({ progressPages: 120 });
    expectUndated(createdReads);

    // The status was restored and the position filled; the dated read is gone.
    const first = readsOf(server, 5101);
    expect(first.filter((read) => read.progressPages === 60)).toHaveLength(1);
    expectUndated(first);
    expect(readsOf(server, 5102)).toEqual([
      expect.objectContaining({ id: 8001, progressPages: 2, startedAt: null, finishedAt: null }),
    ]);

    // Preserved: explicit zero, mismatched edition, unknown finish date.
    expect(readsOf(server, 5103)).toEqual([
      expect.objectContaining({ id: 8002, progressPages: 0, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: 240, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5104)).toEqual([]);
    expect(readsOf(server, 5105)).toEqual([]);
    expect(server.state.userBookForAccount(101, MISMATCH_BOOK_ID)?.editionId).toBe(1999);

    // Only the clear step's explicit nulls carry date keys; no journals exist.
    expectNoDateValues(server);
    expect(mutationCount(server)).toBe(9);
    // Local evidence, the pending queue and the sync consent stay untouched.
    expect(localSnapshot()).toBe(localBefore);
  });

  test("skips books that changed on Hardcover and keeps a second run quiet", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );

    // Someone saves a position on Hardcover between the comparison and the
    // approval, and a removal marker lands for the book ExoShelf would add.
    const live = server.state.userBookForAccount(101, FLAKY_BOOK_ID);
    if (!live?.reads[0]) throw new Error("fixture read not found");
    live.reads[0].progressPages = 999;
    const missing = (await libraryBooks(page)).find(
      (book) => book.title === seededBookTitles.longTitlePdf,
    );
    if (!missing) throw new Error("seeded book not found");
    const db = scratchDatabase();
    db.prepare(
      "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book, updated_at) VALUES (?, 'hardcover', 101, ?, ?)",
    ).run(
      missing.bookUid,
      JSON.stringify({ hardcoverBookId: MISSING_BOOK_ID, removedOnSite: true }),
      STAMP,
    );
    db.close();

    await page.getByTestId("hardcover-rebuild-apply").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 3", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Skipped: 3");
    await expect(page.getByText("This book changed since the comparison.")).toBeVisible();
    await expect(
      page.getByText("You may have removed this book from Hardcover on purpose."),
    ).toBeVisible();
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: 999 }),
    ]);
    expect(server.state.userBooksOf(101).some((row) => row.bookId === MISSING_BOOK_ID)).toBe(false);
    expect(mutationVariables(server).join("\n")).not.toMatch(/"id":8003/);
    expectNoDateValues(server);

    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    const afterFirstRun = mutationCount(server);

    // A second comparison finds nothing left to change and offers no apply action.
    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-rebuild-totals")).toContainText(
      "Missing positions: 0",
    );
    await expect(page.getByTestId("hardcover-rebuild-totals")).toContainText("Missing statuses: 0");
    await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
    await page.getByTestId("hardcover-rebuild-close").click();
    expect(mutationCount(server)).toBe(afterFirstRun);
  });

  test("retries only the approved remainder after a partial failure", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshot();
    // The fill of the pre-existing session 8003 fails; every other write lands.
    server.failNextOperation("UpdateUserBookRead", 8003);

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await page.getByTestId("hardcover-rebuild-apply").click();

    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 5", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 1");
    await expect(page.getByText("Hardcover couldn’t save this position.")).toBeVisible();
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: null, startedAt: null, finishedAt: null }),
    ]);
    const afterFirst = mutationCount(server);

    await page.getByTestId("hardcover-rebuild-retry").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 6", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");

    // Exactly one write retries the gap; the rest reads back as done.
    expect(mutationCount(server) - afterFirst).toBe(1);
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({
        progressPages: 240,
        startedAt: null,
        finishedAt: null,
      }),
    ]);
    expect(readsOf(server, 5102)).toHaveLength(1);
    const first = readsOf(server, 5101);
    expect(first.filter((read) => read.progressPages === 60)).toHaveLength(1);
    expectUndated(first);
    expectNoDateValues(server);
    expect(localSnapshot()).toBe(localBefore);
  });
});
