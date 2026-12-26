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
  mutationVariables,
  setDeviceBinding,
} from "../setup/hardcoverRebuild.js";
import {
  expectNoDateValues,
  expectUndated,
  libraryBooks,
  MISSING_BOOK_ID,
  openComparison,
  readsOf,
  seedEvidence,
  seedSyncChoice,
  twoAccountApplyScenario,
} from "../setup/hardcoverRebuildApply.js";

/** Interrupted execution and safe retry for the recovery apply flow. The
 * scenario carries a second account whose rows no write may ever touch. */

test.describe("Hardcover recovery apply interruptions (exoshelf-8sfi.4)", () => {
  let bindingBeforeSuite: number | null | undefined;
  let bindingBeforeTest: number | null;

  test.afterAll(() => {
    expect(deviceBinding()).toBe(bindingBeforeSuite);
  });

  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, twoAccountApplyScenario);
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

  test("recovers a lost insert response without creating a second entry", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    // The entry is created but its response never comes back.
    server.landThenFailNextOperation("InsertStatusUserBook");

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await page.getByTestId("hardcover-rebuild-apply").click();

    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 4", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 1");
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Skipped: 1");
    await expect(page.getByText("Hardcover couldn’t add the entry.")).toBeVisible();

    await page.getByTestId("hardcover-rebuild-retry").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 6", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");
    await expect(page.getByText("The entry was already on Hardcover.")).toBeVisible();

    // At most one entry per Hardcover book: the retry found the landed insert
    // instead of sending a second one.
    expect(server.graphqlBodies("InsertStatusUserBook")).toHaveLength(1);
    const created = server.state.userBooksOf(101).find((row) => row.bookId === MISSING_BOOK_ID);
    expect(created).toMatchObject({ editionId: 11, statusId: 2 });
    expect(created?.reads).toHaveLength(1);
    expect(created?.reads[0]).toMatchObject({ progressPages: 120 });
    expectUndated(created?.reads ?? []);
    expectNoDateValues(server);
  });

  test("recovers a lost status write and leaves no date the clear could not reach", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    // The status lands and the server dates a read, but the response is lost
    // before ExoShelf can clear the date.
    server.landThenFailNextOperation("UpdateUserBookStatus");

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

    await page.getByTestId("hardcover-rebuild-retry").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 6", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");
    await expect(page.getByText("The status was already on Hardcover.")).toBeVisible();

    // The retry found the status and cleared the date the lost response left
    // behind: no second status write, and no dated read anywhere.
    expect(server.graphqlBodies("UpdateUserBookStatus")).toHaveLength(1);
    const first = readsOf(server, 5101);
    expect(first.filter((read) => read.progressPages === 60)).toHaveLength(1);
    expectUndated(first);
    expectNoDateValues(server);
  });

  test("never writes to another account's entries", async ({ page, hardcoverServer }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshot();
    const elsewhereBefore = JSON.stringify(server.state.userBooksOf(202));

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    await page.getByTestId("hardcover-rebuild-apply").click();
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Completed: 6", {
      timeout: 30000,
    });
    await expect(page.getByTestId("hardcover-rebuild-apply-totals")).toContainText("Failed: 0");

    // Reader (#101) received every write; Elsewhere (#202) kept its rows
    // byte-identical and no mutation ever named one of them.
    expect(server.state.userBooksOf(101).some((row) => row.bookId === MISSING_BOOK_ID)).toBe(true);
    expect(JSON.stringify(server.state.userBooksOf(202))).toBe(elsewhereBefore);
    expect(mutationVariables(server).join("\n")).not.toMatch(/6101|6102|9001|9002/);
    expectNoDateValues(server);
    expect(localSnapshot()).toBe(localBefore);
  });
});
