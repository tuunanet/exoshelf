import { expect, launchElectronApp, test, type Page } from "../fixtures/electron-app.js";
import {
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
  signOutHardcover,
} from "../setup/hardcover.js";
import {
  clearLocalEvidence,
  mutationCount,
  mutationVariables,
  scratchDatabase,
} from "../setup/hardcoverRebuild.js";
import { seededBookTitles } from "../setup/fixtures.js";
import {
  expectNoDateValues,
  expectUndated,
  libraryBooks,
  MISSING_BOOK_ID,
  readsOf,
  seedEvidence,
  seedSyncChoice,
  twoAccountApplyScenario,
} from "../setup/hardcoverRebuildApply.js";
import {
  closeRecoveryComparison,
  localSnapshotWithoutRecovery,
  readRecoveryConsent,
  seedRemovalMarker,
} from "../setup/hardcoverRecovery.js";
import { waitForLibraryView } from "./helpers.js";
import { duneFixture } from "../../tests/support/hardcover/fixtureScenarios.js";

process.env.EXOSHELF_HARDCOVER_RECOVERY_RETRY_MS = "2000";

const CHECK_BOOK_ID = duneFixture.id;

async function revealRecoveryStart(page: Page): Promise<void> {
  const start = page.getByTestId("hardcover-recovery-start");
  if (!(await start.isVisible())) {
    await page.getByText("Advanced", { exact: true }).click();
  }
  await expect(start).toBeVisible();
}

test.describe("Hardcover recovery run UX (exoshelf-8sfi.6.3)", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, twoAccountApplyScenario);
    hardcoverServer?.setExpiresIn(3600);
    clearLocalEvidence();
    await signInHardcover(page, "Reader");
    seedEvidence(await libraryBooks(page));
    seedSyncChoice();
    hardcoverServer!.clearRequests();
  });

  test("auto-runs the comparison on an account switch and lands on the results", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await signOutHardcover(page);
    server.switchAccount(202);
    await page.getByTestId("hardcover-enabled").check();
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });

    await expect(page.getByTestId("hardcover-rebuild-dialog")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Elsewhere (#202)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-rebuild-totals")).toContainText("Suggested additions");
    await expect(page.getByTestId("hardcover-recovery-consent-ask")).toContainText(
      "Recover this library to the new account?",
    );
    await expect(page.getByTestId("hardcover-rebuild-close")).toHaveText("Not now");
    expect(await readRecoveryConsent(page)).toBeNull();

    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
    const before = server.graphqlBodies("RebuildDestinations").length;
    await page.getByTestId("hardcover-rebuild-open").click();
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Elsewhere (#202)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-recovery-consent-ask")).toHaveCount(0);
    await expect
      .poll(() => server.graphqlBodies("RebuildDestinations").length)
      .toBeGreaterThan(before);
  });

  test("offers Add anyway and Check again per item after a same-account recovery", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const books = await libraryBooks(page);
    const missing = books.find((book) => book.title === seededBookTitles.longTitlePdf);
    if (!missing) throw new Error("seeded book not found");
    seedRemovalMarker(missing.bookUid, MISSING_BOOK_ID, 101);
    server.failNextOperation("RebuildDestinations", CHECK_BOOK_ID);
    const localBefore = localSnapshotWithoutRecovery();

    await revealRecoveryStart(page);
    await page.getByTestId("hardcover-recovery-start").click();
    await expect(page.getByTestId("hardcover-recovery-view")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Recovery finished", {
      timeout: 30000,
    });

    const attention = page.getByRole("region", { name: "Books waiting for a decision" });
    await expect(attention).toContainText(
      "You may have removed this book from Hardcover on purpose.",
    );
    await expect(attention).toContainText("Couldn’t check this book on Hardcover");
    const done = page.getByTestId("hardcover-recovery-done");
    await expect(done).not.toHaveAttribute("open", "");
    await expect(done.locator("summary")).toContainText("changes applied");
    expect(server.state.userBooksOf(101).some((row) => row.bookId === MISSING_BOOK_ID)).toBe(false);

    const lookupsBefore = server.graphqlBodies("RebuildDestinations").length;
    await attention
      .locator("li", { hasText: "Couldn’t check this book on Hardcover" })
      .getByTestId("hardcover-recovery-check")
      .click();
    await expect(attention).not.toContainText("Couldn’t check this book on Hardcover", {
      timeout: 30000,
    });
    await expect
      .poll(() => server.graphqlBodies("RebuildDestinations").length, { timeout: 30000 })
      .toBeGreaterThan(lookupsBefore);
    expect(readsOf(server, 5103)[0]).toMatchObject({ progressPages: 0 });

    await attention
      .locator("li", { hasText: "You may have removed this book from Hardcover on purpose." })
      .getByTestId("hardcover-recovery-approve")
      .click();
    await expect
      .poll(() => server.state.userBooksOf(101).some((row) => row.bookId === MISSING_BOOK_ID), {
        timeout: 30000,
      })
      .toBe(true);
    const created = server.state.userBooksOf(101).find((row) => row.bookId === MISSING_BOOK_ID);
    expect(created).toMatchObject({ editionId: 11, statusId: 2 });
    expect(created?.reads).toHaveLength(1);
    expect(created?.reads[0]).toMatchObject({ progressPages: 120 });
    expectUndated(created?.reads ?? []);
    await expect(attention).not.toContainText(
      "You may have removed this book from Hardcover on purpose.",
    );

    expectNoDateValues(server);
    expect(localSnapshotWithoutRecovery()).toBe(localBefore);
  });

  test("keeps running after the dialog closes and reattaches to the completion report", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const release = server.delayOperation("UpdateUserBookRead", 8003);
    try {
      await revealRecoveryStart(page);
      await page.getByTestId("hardcover-recovery-start").click();
      await expect(page.getByTestId("hardcover-recovery-view")).toBeVisible({ timeout: 30000 });
      await expect
        .poll(() => server.graphqlBodies("UpdateUserBookRead").length, { timeout: 30000 })
        .toBeGreaterThan(0);
      await expect(page.getByTestId("hardcover-rebuild-open")).toBeDisabled();
      await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Applying changes");

      await page.getByTestId("hardcover-rebuild-close").click();
      await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
      release();
      await expect.poll(() => mutationCount(server), { timeout: 30000 }).toBe(9);

      await page.getByTestId("hardcover-recovery-open").click();
      await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Recovery finished");
      await expect(page.getByTestId("hardcover-recovery-progress")).toContainText("Done: 6");
      await expect(page.getByTestId("hardcover-recovery-done").locator("summary")).toContainText(
        "6 changes applied",
      );
      await expect(page.getByTestId("hardcover-rebuild-open")).toBeEnabled();
      expectNoDateValues(server);
    } finally {
      release();
    }
  });

  test("revoking recovery consent in settings stops an active run", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const release = server.delayOperation("UpdateUserBookRead", 8003);
    try {
      await revealRecoveryStart(page);
      await page.getByTestId("hardcover-recovery-start").click();
      await expect
        .poll(() => server.graphqlBodies("UpdateUserBookRead").length, { timeout: 30000 })
        .toBeGreaterThan(0);
      await page.getByTestId("hardcover-rebuild-close").click();
      await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);

      const revoke = page.getByTestId("hardcover-recovery-revoke");
      await expect(revoke).toBeVisible();
      await revoke.click();
      await expect(page.getByTestId("hardcover-recovery-consent")).toHaveCount(0);
      expect(await readRecoveryConsent(page)).toBeNull();

      release();
      await page.waitForTimeout(1500);
      const settled = mutationCount(server);
      await page.waitForTimeout(2500);
      expect(mutationCount(server)).toBe(settled);
      await page.getByTestId("hardcover-recovery-open").click();
      await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Recovery stopped");
      await expect(page.getByTestId("hardcover-recovery-stopped")).toBeVisible();
    } finally {
      release();
    }
  });

  test("the manual Recover this library action does not touch sync-choice consent", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const syncRows = () => {
      const db = scratchDatabase();
      const rows = db
        .prepare(
          "SELECT key, value FROM sync_meta WHERE key IN ('hardcover_sync_choice_account', 'hardcover_sync_choice', 'hardcover_sync_choice_at') ORDER BY key",
        )
        .all();
      db.close();
      return JSON.stringify(rows);
    };
    const before = syncRows();
    await revealRecoveryStart(page);
    await page.getByTestId("hardcover-recovery-start").click();
    await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Recovery finished", {
      timeout: 30000,
    });
    await expect.poll(() => mutationCount(server), { timeout: 30000 }).toBe(9);
    expect(syncRows()).toBe(before);
    expect(readsOf(server, 5102)).toEqual([
      expect.objectContaining({ id: 8001, progressPages: 2, startedAt: null, finishedAt: null }),
    ]);
    expect(mutationVariables(server).join("\n")).not.toMatch(/hardcover_sync_choice/);
  });
  test("asks consent once on an account switch, reuses it on the repeat switch and revokes from settings", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await signOutHardcover(page);
    server.switchAccount(202);
    await page.getByTestId("hardcover-enabled").check();
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });

    const dialog = page.getByTestId("hardcover-rebuild-dialog");
    await expect(dialog).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Elsewhere (#202)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-recovery-consent-ask")).toContainText(
      "Recover this library to the new account?",
    );
    expect(await readRecoveryConsent(page)).toBeNull();
    await page.getByTestId("hardcover-recovery-consent-grant").click();
    await expect(page.getByTestId("hardcover-recovery-view")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-recovery-phase")).toHaveText("Recovery finished", {
      timeout: 30000,
    });
    const granted = (await readRecoveryConsent(page)) as {
      deviceAccountId: number;
      targetAccountId: number;
      consentedAt: string;
    };
    expect(granted).toMatchObject({ deviceAccountId: 101, targetAccountId: 202 });
    expect(server.state.userBooksOf(202).some((row) => row.bookId === MISSING_BOOK_ID)).toBe(true);
    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(dialog).toHaveCount(0);

    await signOutHardcover(page);
    server.switchAccount(202);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    const settled = mutationCount(server);
    await page.waitForTimeout(1500);
    await expect(dialog).toHaveCount(0);
    expect(mutationCount(server)).toBe(settled);
    const kept = (await readRecoveryConsent(page)) as { consentedAt: string };
    expect(kept.consentedAt).toBe(granted.consentedAt);
    await expect(page.getByTestId("hardcover-recovery-consent")).toContainText(
      "Hands-off recovery for this account pair is allowed",
    );

    await signOutHardcover(page);
    server.switchAccount(203);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Third", {
      timeout: 30000,
    });
    await expect(dialog).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Third (#203)",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-recovery-consent-ask")).toBeVisible();
    expect(await readRecoveryConsent(page)).toMatchObject({
      deviceAccountId: 101,
      targetAccountId: 202,
    });
    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("hardcover-recovery-consent")).toContainText(
      "different account pair",
    );

    await page.getByTestId("hardcover-recovery-revoke").click();
    await expect(page.getByTestId("hardcover-recovery-consent")).toHaveCount(0);
    expect(await readRecoveryConsent(page)).toBeNull();
  });

  test("restarting into the two-account situation does not open Settings or the comparison", async ({
    page,
    electronApp,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    expect(await readRecoveryConsent(page)).toBeNull();
    await signOutHardcover(page);
    server.switchAccount(202);
    await page.getByTestId("hardcover-enabled").check();
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    await closeRecoveryComparison(page);
    expect(await readRecoveryConsent(page)).toBeNull();

    await electronApp.close();
    const relaunched = await launchElectronApp({ EXOSHELF_HARDCOVER_BASE_URL: server.baseUrl });
    try {
      const restarted = await relaunched.firstWindow();
      await restarted.emulateMedia({ colorScheme: "light" });
      await expect(restarted.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
      await waitForLibraryView(restarted);
      await installFakeHardcoverBrowser(relaunched);
      await restarted.waitForTimeout(2000);
      await expect(restarted.getByTestId("library-view")).toBeVisible();
      await expect(restarted.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
      await expect(restarted.getByTestId("settings-window")).toHaveCount(0);

      const reminder = restarted.getByRole("button", { name: "Hardcover paused" });
      await reminder.click();
      await expect(restarted.getByTestId("hardcover-sync-choice")).toBeVisible();
      await restarted.getByTestId("hardcover-sync-pause").click();
      await expect(restarted.getByTestId("hardcover-sync-pause")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(restarted.getByTestId("sidebar").getByText("Hardcover paused")).toHaveCount(0);
      await restarted.getByTestId("hardcover-rebuild-open").click();
      await expect(restarted.getByTestId("hardcover-rebuild-dialog")).toBeVisible({
        timeout: 30000,
      });
      await closeRecoveryComparison(restarted);
      expect(await readRecoveryConsent(restarted)).toBeNull();
    } finally {
      await relaunched.close();
    }
  });
});
