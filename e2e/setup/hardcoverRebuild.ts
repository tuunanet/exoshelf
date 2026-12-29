import { DatabaseSync } from "node:sqlite";

import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";

/** Scratch-database helpers shared by the Hardcover rebuild E2E specs. */

export function scratchDatabase(): DatabaseSync {
  const databasePath = process.env.TEST_DATABASE_PATH;
  if (!databasePath || !databasePath.includes("exoshelf-e2e-")) {
    throw new Error(
      "TEST_DATABASE_PATH must point at this run's scratch dir — refusing to touch anything else",
    );
  }
  return new DatabaseSync(databasePath);
}

export function clearLocalEvidence(): void {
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
    "DELETE FROM sync_meta WHERE key IN ('hardcover_account_id', 'hardcover_verified_account_id', 'hardcover_legacy_prompt', 'hardcover_sync_choice_account', 'hardcover_sync_choice', 'hardcover_sync_choice_at', 'hardcover_recovery_device_account', 'hardcover_recovery_target_account', 'hardcover_recovery_consented_at', 'hardcover_recovery_dirty_reads')",
  ).run();
  db.close();
}

export function deviceBinding(): number | null {
  const db = scratchDatabase();
  const row = db.prepare("SELECT value FROM sync_meta WHERE key = 'hardcover_account_id'").get() as
    | { value: string }
    | undefined;
  db.close();
  return row === undefined ? null : Number(row.value);
}

export function setDeviceBinding(accountId: number | null): void {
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

export function localSnapshot(): string {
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

export function remoteSnapshot(server: FixtureHardcoverServer): string {
  return JSON.stringify({
    a: server.state.userBooksOf(101),
    b: server.state.userBooksOf(202),
    c: server.state.userBooksOf(203),
  });
}

export function mutationCount(server: FixtureHardcoverServer): number {
  return server.graphqlBodies().filter((body) => /^\s*mutation\s+\w+/.test(body.query)).length;
}

/** Every mutation's variables sent so far, for input-side assertions. */
export function mutationVariables(server: FixtureHardcoverServer): string[] {
  return server
    .graphqlBodies()
    .filter((body) => /^\s*mutation\s+\w+/.test(body.query))
    .map((body) => JSON.stringify(body.variables ?? {}));
}
