import type { Page } from "@playwright/test";

import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";
import { localSnapshot, scratchDatabase } from "./hardcoverRebuild.js";

/** Scratch-database and bridge helpers for the recovery consent E2E specs. */

export const RECOVERY_STAMP = "2026-01-01T00:00:00.000Z";

/** The live fixture read (the state accessors hand out copies otherwise). */
export function liveFixtureRead(
  server: FixtureHardcoverServer,
  accountId: number,
  readId: number,
): { progressPages: number | null } {
  for (const row of server.state.userBooksOf(accountId)) {
    const entry = server.state.userBookForAccount(accountId, row.bookId);
    const read = entry?.reads.find((candidate) => candidate.id === readId);
    if (read) return read;
  }
  throw new Error(`fixture read not found: ${readId}`);
}

/** A consent record as a restart would find it, without any run in between. */
export function seedRecoveryConsent(deviceAccountId: number, targetAccountId: number): void {
  const db = scratchDatabase();
  const write = db.prepare(
    "INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  write.run("hardcover_recovery_device_account", String(deviceAccountId));
  write.run("hardcover_recovery_target_account", String(targetAccountId));
  write.run("hardcover_recovery_consented_at", RECOVERY_STAMP);
  db.close();
}

/** Grant consent through the public bridge, the way Settings will. */
export function grantRecovery(page: Page): Promise<unknown> {
  return page.evaluate(() => window.exoshelf!.hardcoverRecoveryConsentGrant());
}

export function revokeRecovery(page: Page): Promise<unknown> {
  return page.evaluate(() => window.exoshelf!.hardcoverRecoveryConsentRevoke());
}

export function readRecoveryConsent(page: Page): Promise<unknown> {
  return page.evaluate(() => window.exoshelf!.hardcoverRecoveryConsent());
}

/** Local state minus the recovery keys a grant is expected to write. */
export function localSnapshotWithoutRecovery(): string {
  const parsed = JSON.parse(localSnapshot()) as { sync_meta: Array<{ key: string }> };
  parsed.sync_meta = parsed.sync_meta.filter((row) => !row.key.startsWith("hardcover_recovery_"));
  return JSON.stringify(parsed);
}

/** A cached trace that the signed-in account removed one book on purpose. */
export function seedRemovalMarker(bookUid: string, hardcoverBookId: number, accountId = 101): void {
  const db = scratchDatabase();
  db.prepare(
    "INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book, updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  ).run(
    bookUid,
    accountId,
    JSON.stringify({
      hardcoverBookId,
      status: "Currently Reading",
      userBookId: 9001,
      removedOnSite: true,
    }),
    RECOVERY_STAMP,
  );
  db.close();
}

/** Wait for the auto-triggered comparison and close it so settings is usable. */
export async function closeRecoveryComparison(page: Page): Promise<void> {
  const dialog = page.getByTestId("hardcover-rebuild-dialog");
  await dialog.waitFor({ state: "visible", timeout: 30000 });
  await page.getByTestId("hardcover-rebuild-close").click();
  await dialog.waitFor({ state: "detached" });
}
