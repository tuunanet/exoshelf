import { expect, test } from "../fixtures/electron-app.js";
import { launchElectronApp } from "../fixtures/electron-app.js";
import {
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
} from "../setup/hardcover.js";
import {
  clearLocalEvidence,
  mutationCount,
  mutationVariables,
  scratchDatabase,
} from "../setup/hardcoverRebuild.js";
import {
  applyScenario,
  expectNoDateValues,
  expectUndated,
  libraryBooks,
  MISSING_BOOK_ID,
  readsOf,
  seedEvidence,
  seedSyncChoice,
} from "../setup/hardcoverRebuildApply.js";
import {
  liveFixtureRead,
  localSnapshotWithoutRecovery,
  readRecoveryConsent,
  revokeRecovery,
  seedRecoveryConsent,
} from "../setup/hardcoverRecovery.js";
import { waitForLibraryView } from "./helpers.js";

test.describe("Hardcover recovery resume across a restart (exoshelf-8sfi.6.1)", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, applyScenario);
    hardcoverServer?.setExpiresIn(3600);
    clearLocalEvidence();
    await signInHardcover(page, "Reader");
    seedEvidence(await libraryBooks(page));
    seedSyncChoice();
    hardcoverServer!.clearRequests();
  });

  test("resumes only outstanding gaps and never re-applies completed changes", async ({
    page,
    hardcoverServer,
    electronApp,
  }) => {
    const server = hardcoverServer!;
    // A change a previous run already completed: the approved position is on
    // Hardcover, so the resumed run must leave that read alone.
    liveFixtureRead(server, 101, 8001).progressPages = 2;
    // The seeded queue row would drain during the long restart window and
    // muddy the mutation counts; the restart test is about the gaps.
    const db = scratchDatabase();
    db.prepare("DELETE FROM book_provider_pending_progress").run();
    db.close();

    await electronApp.close();
    seedRecoveryConsent(101, 101);
    const localBefore = localSnapshotWithoutRecovery();
    const relaunched = await launchElectronApp({
      EXOSHELF_HARDCOVER_BASE_URL: server.baseUrl,
    });
    try {
      const restarted = await relaunched.firstWindow();
      await restarted.emulateMedia({ colorScheme: "light" });
      await expect(restarted.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
      await waitForLibraryView(restarted);
      await installFakeHardcoverBrowser(relaunched);

      // The startup resume applies the outstanding gaps without any UI.
      try {
        await expect.poll(() => mutationCount(server), { timeout: 30000 }).toBe(8);
      } catch (error) {
        throw new Error(`resume run stalled; mutations: ${mutationVariables(server).join(" | ")}`, {
          cause: error,
        });
      }
      const created = server.state.userBooksOf(101).find((row) => row.bookId === MISSING_BOOK_ID);
      expect(created).toMatchObject({ editionId: 11, statusId: 2 });
      expect(created?.reads).toHaveLength(1);
      const first = readsOf(server, 5101);
      expect(first.filter((row) => row.progressPages === 60)).toHaveLength(1);
      expectUndated(first);
      expect(readsOf(server, 5106)).toEqual([
        expect.objectContaining({
          id: 8003,
          progressPages: 240,
          startedAt: null,
          finishedAt: null,
        }),
      ]);

      // The completed change kept its one read: no duplicate read, no rewrite.
      expect(readsOf(server, 5102)).toEqual([
        expect.objectContaining({ id: 8001, progressPages: 2, startedAt: null, finishedAt: null }),
      ]);
      expect(mutationVariables(server).join("\n")).not.toMatch(/"id":8001/);
      expectNoDateValues(server);
      expect(localSnapshotWithoutRecovery()).toBe(localBefore);

      // Revoking ends recovery for good: nothing runs afterwards.
      await revokeRecovery(restarted);
      expect(await readRecoveryConsent(restarted)).toBeNull();
      const settled = mutationCount(server);
      await restarted.waitForTimeout(3000);
      expect(mutationCount(server)).toBe(settled);
    } finally {
      await relaunched.close();
    }
  });
});
