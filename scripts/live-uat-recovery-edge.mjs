/** Edge cases for cross-account recovery and manual same-account recovery live. */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  closeApp,
  credentialsJson,
  enableHardcover,
  encryptWithSafeStorage,
  launchApp,
  localSnapshot,
  openHardcoverSettings,
  recoveryConsentKeys,
  revealControl,
  screenshot,
  seedSyncChoice,
  signedInAs,
  statusMatches,
  syncMetaValue,
} from "./hardcover-live-uat-support.mjs";
import {
  graphql,
  pickCatalogSet,
  remoteForBook,
  remoteStatus,
  seedDerivedEpubs,
  waitUntil,
} from "./live-uat-helpers.mjs";
import { waitUntilText } from "./live-uat-recovery.mjs";

function seedEvidenceRows(databasePath, rows) {
  const db = new DatabaseSync(databasePath);
  try {
    for (const row of rows) {
      db.prepare(
        "INSERT INTO book_provider_links (book_uid, provider, remote_id, status, status_updated_at) VALUES (?, 'hardcover', ?, NULL, NULL) ON CONFLICT(book_uid, provider) DO UPDATE SET remote_id = excluded.remote_id",
      ).run(row.bookUid, String(row.book.bookId));
      db.prepare(
        "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, updated_at) VALUES (?, 'hardcover', ?, ?, ?) ON CONFLICT(book_uid, provider) DO UPDATE SET edition_id = excluded.edition_id, facts = excluded.facts, updated_at = excluded.updated_at",
      ).run(
        row.bookUid,
        row.book.editionId,
        JSON.stringify({
          hardcoverBookId: row.book.bookId,
          edition: { id: row.book.editionId, pages: row.book.pages },
        }),
        new Date().toISOString(),
      );
      db.prepare(
        "INSERT INTO reading_progress (book_uid, progress_percent, updated_at) VALUES (?, ?, ?) ON CONFLICT(book_uid) DO UPDATE SET progress_percent = excluded.progress_percent, updated_at = excluded.updated_at",
      ).run(row.bookUid, row.percent, new Date().toISOString());
    }
  } finally {
    db.close();
  }
}

async function localBooksByTitle(page) {
  const books = await page.evaluate(() => window.exoshelf.invoke("list_books", {}));
  return new Map(books.map((b) => [b.title, b.bookUid]));
}

async function bootstrapTokenA(ctx) {
  const { profile, state, accounts, tokens, step } = ctx;
  const catalog = await pickCatalogSet(tokens.a, 3);
  seedDerivedEpubs(profile, [
    { localTitle: "Qzxv EdgeOne", file: "edge-one.epub", isbn13: null, author: "Edge" },
    { localTitle: "Qzxv EdgeTwo", file: "edge-two.epub", isbn13: null, author: "Edge" },
    { localTitle: "Qzxv EdgeThree", file: "edge-three.epub", isbn13: null, author: "Edge" },
  ]);
  await launchApp(profile, null, state);
  const tokenA = await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a));
  const tokenB = await encryptWithSafeStorage(state.app, credentialsJson(accounts.b, tokens.b));
  await closeApp(state);
  return { catalog, tokenA, tokenB };
}

export async function runRecoveryEdge(ctx) {
  const { tokens, accounts, profile, state, step } = ctx;
  const { catalog, tokenA, tokenB } = await bootstrapTokenA(ctx);
  const titles = ["Qzxv EdgeOne", "Qzxv EdgeTwo", "Qzxv EdgeThree"];

  await step("seed local evidence on A and a pre-existing dated entry on B", async () => {
    const page = await launchApp(profile, tokenA, state);
    await openHardcoverSettings(page);
    await enableHardcover(page);
    await page.reload();
    await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
    await openHardcoverSettings(page);
    await signedInAs(page, accounts.a.username);
    await waitUntil(
      () => syncMetaValue(profile.databasePath, "hardcover_account_id") === String(accounts.a.id),
      { timeout: 45000, label: "binding A" },
    );
    const uids = await localBooksByTitle(page);
    seedEvidenceRows(profile.databasePath, [
      { bookUid: uids.get(titles[0]), book: catalog[0], percent: 100 },
      { bookUid: uids.get(titles[1]), book: catalog[1], percent: 40 },
      { bookUid: uids.get(titles[2]), book: catalog[2], percent: 50 },
    ]);
    seedSyncChoice(profile.databasePath, accounts.b.id);

    await graphql(
      tokens.b,
      "mutation PreShelf($o: UserBookCreateInput!) { insert_user_book(object: $o) { id error } }",
      { o: { book_id: catalog[1].bookId, status_id: 4, edition_id: catalog[1].editionId } },
    );
    const pre = await remoteForBook(tokens.b, catalog[1].bookId);
    await graphql(
      tokens.b,
      "mutation PreRead($u: Int!, $o: DatesReadInput!) { insert_user_book_read(user_book_id: $u, user_book_read: $o) { id user_book_read { id started_at progress_pages } } }",
      { u: pre.id, o: { progress_pages: 12, started_at: "2026-12-05" } },
    );
    await page.getByTestId("hardcover-sign-out").click();
    await page.getByTestId("hardcover-sign-in").waitFor({ state: "visible", timeout: 30000 });
    await closeApp(state);
    return "A evidence 100/40/50%; B holds catalog[1] Paused with a 2026-12-05 dated read at 12p";
  });

  let localBefore;
  await step("switch to B and grant one-consent hands-off recovery", async () => {
    const page = await launchApp(profile, tokenB, state);
    await page
      .getByTestId("hardcover-rebuild-dialog")
      .waitFor({ state: "visible", timeout: 60000 });
    await page
      .getByTestId("hardcover-recovery-consent-ask")
      .waitFor({ state: "visible", timeout: 30000 });
    localBefore = localSnapshot(profile.databasePath, { withoutRecovery: true });
    await screenshot(page, profile, "edge-01-ask.png");
    await page.getByTestId("hardcover-recovery-consent-grant").click();
    await page.getByTestId("hardcover-recovery-view").waitFor({ state: "visible", timeout: 30000 });
    await waitUntilText(page, "hardcover-recovery-phase", "Recovery finished", 150000);
    const snapshot = await page.evaluate(() => window.exoshelf.hardcoverRecoveryRun());
    fs.writeFileSync(
      path.join(profile.artifactsDir, "recovery-edge-run.json"),
      JSON.stringify(snapshot, null, 2),
    );
    const failed = (snapshot?.items ?? []).filter((r) => r.state === "failed");
    if (failed.length > 0) {
      throw new Error(`failed recovery items: ${JSON.stringify(failed)}`);
    }
    return `phase finished; totals ${JSON.stringify(snapshot?.totals)}`;
  });

  await step(
    "missing finished and reading entries landed undated; B's pre-existing status, position and date kept",
    async () => {
      const first = await remoteForBook(tokens.b, catalog[0].bookId);
      const second = await remoteForBook(tokens.b, catalog[1].bookId);
      const third = await remoteForBook(tokens.b, catalog[2].bookId);
      if (!first || !statusMatches(first, "read", "read"))
        throw new Error(`catalog[0] not Read: ${JSON.stringify(first?.user_book_status)}`);
      if (!third || !statusMatches(third, "currently reading", "reading"))
        throw new Error("catalog[2] not Currently Reading");
      for (const [tag, row] of [
        ["first", first],
        ["third", third],
      ]) {
        for (const read of row.user_book_reads ?? []) {
          if (read.started_at !== null || read.finished_at !== null) {
            throw new Error(
              `${tag} still has a dated read after recovery: ${JSON.stringify(read)}`,
            );
          }
        }
      }
      const expectedPage = Math.min(
        Math.max(1, Math.round(0.5 * catalog[2].pages)),
        Math.max(1, catalog[2].pages - 1),
      );
      if (!(third.user_book_reads ?? []).some((r) => r.progress_pages === expectedPage)) {
        throw new Error(
          `catalog[2] missing expected page ${expectedPage}: ${JSON.stringify(third.user_book_reads)}`,
        );
      }
      if (remoteStatus(second) !== "Paused")
        throw new Error(`catalog[1] status changed to ${remoteStatus(second)}`);
      const keptRead = (second.user_book_reads ?? []).find((r) => r.started_at === "2026-12-05");
      if (!keptRead) {
        throw new Error(
          `pre-existing dated read lost its date: ${JSON.stringify(second.user_book_reads)}`,
        );
      }
      if (localSnapshot(profile.databasePath, { withoutRecovery: true }) !== localBefore) {
        throw new Error("local state outside recovery keys changed during edge recovery");
      }
      await screenshot(state.page, profile, "edge-02-verified.png");
      return `undated additions ok; catalog[2] at ${expectedPage}p; catalog[1] kept Paused, 12p and 2026-12-05 start`;
    },
  );
}

export async function runSameAccountRecovery(ctx) {
  const { tokens, accounts, profile, state, step } = ctx;
  const catalog = await pickCatalogSet(tokens.a, 1);
  const book = catalog[0];
  seedDerivedEpubs(profile, [
    { localTitle: "Qzxv ManualSame", file: "same-manual.epub", isbn13: null, author: "Manual" },
  ]);
  await launchApp(profile, null, state);
  const tokenA = await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a));
  await closeApp(state);

  await step("bind account A and seed a locally finished book missing on A remotely", async () => {
    const page = await launchApp(profile, tokenA, state);
    await openHardcoverSettings(page);
    await enableHardcover(page);
    await page.reload();
    await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
    await openHardcoverSettings(page);
    await signedInAs(page, accounts.a.username);
    await waitUntil(
      () => syncMetaValue(profile.databasePath, "hardcover_account_id") === String(accounts.a.id),
      { timeout: 45000, label: "binding A" },
    );
    const uids = await localBooksByTitle(page);
    seedEvidenceRows(profile.databasePath, [
      { bookUid: uids.get("Qzxv ManualSame"), book, percent: 100 },
    ]);
    if ((await page.getByTestId("hardcover-rebuild-dialog").count()) !== 0) {
      throw new Error("same-account profile auto-opened the recovery dialog");
    }
    return "same account A; no auto-trigger";
  });

  await step(
    "manual Recover this library button restores the missing entry hands-off",
    async () => {
      const page = state.page;
      await revealControl(page, "hardcover-recovery-start");
      await page.getByTestId("hardcover-recovery-start").click();
      await page
        .getByTestId("hardcover-rebuild-dialog")
        .waitFor({ state: "visible", timeout: 30000 });
      await page
        .getByTestId("hardcover-recovery-view")
        .waitFor({ state: "visible", timeout: 30000 });
      await waitUntilText(page, "hardcover-recovery-phase", "Recovery finished", 150000);
      const row = await remoteForBook(tokens.a, book.bookId);
      if (!row || !statusMatches(row, "read", "read")) {
        throw new Error(`same-account recovery did not create Read entry: ${JSON.stringify(row)}`);
      }
      for (const read of row.user_book_reads ?? []) {
        if (read.started_at !== null || read.finished_at !== null) {
          throw new Error(`same-account recovery left a dated read: ${JSON.stringify(read)}`);
        }
      }
      const consent = Object.fromEntries(
        recoveryConsentKeys(profile.databasePath).map((r) => [r.key, r.value]),
      );
      await screenshot(page, profile, "same-account-recovery.png");
      return `manual recovery created undated Read entry on ${accounts.a.username}; consent keys ${Object.keys(consent).length}`;
    },
  );
}
