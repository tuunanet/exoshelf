import { expect, test } from "../fixtures/electron-app.js";
import {
  closeHardcoverSettings,
  enableHardcover,
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
  signOutHardcover,
} from "../setup/hardcover.js";
import { clearLocalEvidence, mutationCount, mutationVariables } from "../setup/hardcoverRebuild.js";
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
  grantRecovery,
  localSnapshotWithoutRecovery,
  readRecoveryConsent,
  revokeRecovery,
} from "../setup/hardcoverRecovery.js";

// The recovery retry ladder collapses to one short rung so the backoff
// slices finish in seconds instead of the production 60s first wait.
process.env.EXOSHELF_HARDCOVER_RECOVERY_RETRY_MS = "2000";

test.describe("Hardcover recovery consent (exoshelf-8sfi.6.1)", () => {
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

  test("grant applies the safe subset hands-off and leaves local state and sync consent untouched", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshotWithoutRecovery();

    const status = await grantRecovery(page);
    expect(status).toMatchObject({
      recoveryConsent: { deviceAccountId: 101, targetAccountId: 101 },
    });

    await expect.poll(() => mutationCount(server), { timeout: 30000 }).toBe(9);
    const created = server.state.userBooksOf(101).find((row) => row.bookId === MISSING_BOOK_ID);
    expect(created).toMatchObject({ editionId: 11, statusId: 2 });
    const createdReads = created?.reads ?? [];
    expect(createdReads).toHaveLength(1);
    expect(createdReads[0]).toMatchObject({ progressPages: 120 });
    expectUndated(createdReads);

    const first = readsOf(server, 5101);
    expect(first.filter((read) => read.progressPages === 60)).toHaveLength(1);
    expectUndated(first);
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
    expectNoDateValues(server);

    // Local evidence, the pending queue and the sync consent stay untouched.
    expect(localSnapshotWithoutRecovery()).toBe(localBefore);
    const record = await readRecoveryConsent(page);
    expect(record).toMatchObject({ deviceAccountId: 101, targetAccountId: 101 });
  });

  test("the record is reused for the same pair and never moves to another pair", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const remoteBefore = JSON.stringify(server.state.userBooksOf(202));
    const granted = (await grantRecovery(page)) as {
      recoveryConsent: { consentedAt: string };
    };
    const stamped = granted.recoveryConsent.consentedAt;

    // Granting again for the same pair reuses the record unchanged.
    const again = (await grantRecovery(page)) as {
      recoveryConsent: { consentedAt: string };
    };
    expect(again.recoveryConsent.consentedAt).toBe(stamped);

    // A different target account signs in: the record still names the old
    // pair, so callers ask again, and the new account's rows stay untouched.
    await signOutHardcover(page);
    server.switchAccount(202);
    await enableHardcover(page);
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Elsewhere", {
      timeout: 30000,
    });
    const kept = await readRecoveryConsent(page);
    expect(kept).toMatchObject({ deviceAccountId: 101, targetAccountId: 101 });
    expect(JSON.stringify(server.state.userBooksOf(202))).toBe(remoteBefore);

    // Granting under the new pair replaces the single-slot record.
    await closeHardcoverSettings(page);
    const replaced = await grantRecovery(page);
    expect(replaced).toMatchObject({
      recoveryConsent: { deviceAccountId: 101, targetAccountId: 202 },
    });
    await revokeRecovery(page);
    expect(await readRecoveryConsent(page)).toBeNull();
  });

  test("revoking stops the run and prevents any further apply", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.failNextOperation("UpdateUserBookRead", 8003);
    await grantRecovery(page);

    // Once the failed fill is on the wire, the run is between passes with a
    // backoff retry pending. Revoke must win that race and hold.
    await expect
      .poll(() => mutationVariables(server).some((body) => body.includes('"id":8003')), {
        timeout: 30000,
      })
      .toBe(true);
    await revokeRecovery(page);
    expect(await readRecoveryConsent(page)).toBeNull();
    const settled = mutationCount(server);
    await page.waitForTimeout(3000);
    expect(mutationCount(server)).toBe(settled);
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: null, startedAt: null, finishedAt: null }),
    ]);
    expectNoDateValues(server);
  });

  test("a failed write retries hands-off without duplicating entries or reads", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    const localBefore = localSnapshotWithoutRecovery();
    server.failNextOperation("UpdateUserBookRead", 8003);

    await grantRecovery(page);
    await expect
      .poll(() => readsOf(server, 5106)[0]?.progressPages ?? null, { timeout: 30000 })
      .toBe(240);

    // Exactly one write retried the gap; every completed change read back as
    // done instead of being written a second time.
    expect(readsOf(server, 5106)).toEqual([
      expect.objectContaining({ id: 8003, progressPages: 240, startedAt: null, finishedAt: null }),
    ]);
    expect(readsOf(server, 5102)).toHaveLength(1);
    const first = readsOf(server, 5101);
    expect(first.filter((read) => read.progressPages === 60)).toHaveLength(1);
    expectUndated(first);
    const created = server.state.userBooksOf(101).filter((row) => row.bookId === MISSING_BOOK_ID);
    expect(created).toHaveLength(1);
    expect(created[0]?.reads).toHaveLength(1);
    expectNoDateValues(server);
    expect(mutationCount(server)).toBe(10);
    expect(localSnapshotWithoutRecovery()).toBe(localBefore);
  });
});
