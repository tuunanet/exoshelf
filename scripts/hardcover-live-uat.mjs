#!/usr/bin/env node
/**
 * Opt-in live UAT for cross-account Hardcover recovery (exoshelf-8sfi.6) against
 * two real Hardcover accounts. Never runs in CI.
 *
 * Setup: create a Personal access key for each account on hardcover.app
 * (Profile > API keys) and write {"a": "<key>", "b": "<key>"} to
 * ~/.config/exoshelf-uat/tokens.json (mode 600), or pass --tokens <path> or
 * HARDCOVER_UAT_TOKENS. Token A is the account that signs in first (previous
 * device account); token B is the new account that recovery targets. Revoke
 * both keys after the run.
 *
 * Run: just build-debug && node scripts/hardcover-live-uat.mjs
 *
 * The harness wipes both Hardcover libraries at the start and in the final
 * cleanup (also on failure), so both end with zero books. Screenshots, logs
 * and summary land in artifacts/live-uat/<run-id>/.
 */
import fs from "node:fs";
import path from "node:path";

import {
  SEEDED_BOOKS,
  closeApp,
  credentialsJson,
  enableHardcover,
  encryptWithSafeStorage,
  fetchMe,
  launchApp,
  listBooks,
  listUserBooks,
  loadTokens,
  localSnapshot,
  makeProfile,
  openHardcoverSettings,
  parseArgs,
  pickLiveBooks,
  recoveryConsentKeys,
  remoteUserBooks,
  revealControl,
  screenshot,
  seedEvidence,
  seedSyncChoice,
  signedInAs,
  sleep,
  statusMatches,
  syncMetaValue,
  validateBuild,
  waitUntil,
  wipeLibrary,
} from "./hardcover-live-uat-support.mjs";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  validateBuild();
  const tokens = loadTokens(args.tokensPath);
  const accounts = { a: await fetchMe(tokens.a), b: await fetchMe(tokens.b) };
  if (accounts.a.id === accounts.b.id)
    throw new Error("the two tokens belong to the same Hardcover account; use two accounts");
  const profile = makeProfile();
  const state = { app: null, page: null };
  const report = {
    runId: profile.runId,
    result: "fail",
    accounts: { a: accounts.a, b: accounts.b },
    steps: [],
    cleanup: null,
    error: null,
  };
  const step = async (name, fn) => {
    const started = Date.now();
    try {
      const detail = await fn();
      report.steps.push({ name, status: "pass", detail: detail ?? "", ms: Date.now() - started });
      console.log(`✓ ${name}${detail ? `: ${detail}` : ""}`);
    } catch (error) {
      report.steps.push({ name, status: "fail", detail: error.message, ms: Date.now() - started });
      console.error(`✗ ${name}: ${error.message}`);
      throw error;
    }
  };

  console.log(
    `[live-uat] A=@${accounts.a.username} (#${accounts.a.id}) -> B=@${accounts.b.username} (#${accounts.b.id})`,
  );
  console.log(`[live-uat] artifacts: ${profile.artifactsDir}`);

  try {
    await step("pre-clean both Hardcover libraries", async () => {
      const removedA = await wipeLibrary(tokens.a);
      const removedB = await wipeLibrary(tokens.b);
      return `removed A=${removedA}, B=${removedB}`;
    });

    let tokenBlobs;
    await step("launch app to encrypt tokens and import seeded books", async () => {
      await launchApp(profile, null, state);
      tokenBlobs = {
        a: await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a)),
        b: await encryptWithSafeStorage(state.app, credentialsJson(accounts.b, tokens.b)),
      };
      await closeApp(state);
      return "tokens encrypted, library imported";
    });

    let picked;
    await step("sign in account A, bind device, seed evidence and future-only sync", async () => {
      const page = await launchApp(profile, tokenBlobs.a, state);
      await openHardcoverSettings(page);
      await enableHardcover(page);
      // The identity probe (which verifies the account and binds the device) runs
      // from status() on mount; a reload after enabling triggers it.
      await page.reload();
      await page.getByTestId("app-shell").waitFor({ state: "visible", timeout: 60000 });
      await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
      await openHardcoverSettings(page);
      await signedInAs(page, accounts.a.username);
      await waitUntil(
        () => syncMetaValue(profile.databasePath, "hardcover_account_id") === String(accounts.a.id),
        { timeout: 45000, label: `device binding to account ${accounts.a.id}` },
      );
      picked = await pickLiveBooks(tokens.a);
      const books = await listBooks(page);
      seedEvidence(
        profile.databasePath,
        new Map(books.map((book) => [book.title, book.bookUid])),
        picked,
      );
      seedSyncChoice(profile.databasePath, accounts.b.id);
      await screenshot(page, profile, "01-account-a-evidence.png");
      await page.getByTestId("hardcover-sign-out").click();
      await page.getByTestId("hardcover-sign-in").waitFor({ state: "visible", timeout: 30000 });
      await closeApp(state);
      return `finished=${picked.finished.title}#${picked.finished.bookId} (${picked.finished.pages}p), reading=${picked.reading.title}#${picked.reading.bookId} (${picked.reading.pages}p)`;
    });

    const bookIds = [picked.finished.bookId, picked.reading.bookId];
    let localBefore;
    await step("switch to account B: comparison auto-runs with the one-consent ask", async () => {
      const page = await launchApp(profile, tokenBlobs.b, state);
      await page
        .getByTestId("hardcover-rebuild-dialog")
        .waitFor({ state: "visible", timeout: 60000 });
      const ask = page.getByTestId("hardcover-recovery-consent-ask");
      await ask.waitFor({ state: "visible", timeout: 30000 });
      const destination = (
        (await page.getByTestId("hardcover-rebuild-destination").textContent()) ?? ""
      ).trim();
      if (!destination.includes(`Hardcover account: ${accounts.b.username} (#${accounts.b.id})`)) {
        throw new Error(`destination "${destination}" does not name account B`);
      }
      if (!((await ask.textContent()) ?? "").includes("Recover this library to the new account?")) {
        throw new Error("consent ask copy missing");
      }
      const totals = ((await page.getByTestId("hardcover-rebuild-totals").textContent()) ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (!totals.includes("Suggested additions"))
        throw new Error(`totals missing suggested additions: ${totals}`);
      const existing = recoveryConsentKeys(profile.databasePath);
      if (existing.length > 0)
        throw new Error(`consent record exists before consent: ${JSON.stringify(existing)}`);
      await screenshot(page, profile, "02-switch-consent-ask.png");
      localBefore = localSnapshot(profile.databasePath, { withoutRecovery: true });
      return `destination ok; totals: ${totals}`;
    });

    await step("grant consent: hands-off recovery works and finishes", async () => {
      const page = state.page;
      await page.getByTestId("hardcover-recovery-consent-grant").click();
      await page
        .getByTestId("hardcover-recovery-view")
        .waitFor({ state: "visible", timeout: 30000 });
      await waitUntilText(page, "hardcover-recovery-phase", "Recovery finished", 90000);
      const progress = ((await page.getByTestId("hardcover-recovery-progress").textContent()) ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const done = ((await page.getByTestId("hardcover-recovery-done").textContent()) ?? "")
        .replace(/\s+/g, " ")
        .trim();
      await screenshot(page, profile, "03-completion-report.png");
      const snapshot = await page.evaluate(() => window.exoshelf.hardcoverRecoveryRun());
      fs.writeFileSync(
        path.join(profile.artifactsDir, "recovery-run.json"),
        `${JSON.stringify(snapshot, null, 2)}\n`,
      );
      const skipReasons = (snapshot?.items ?? [])
        .filter((row) => row.state === "skipped")
        .map(
          (row) =>
            `${row.titles?.join(", ")}:${row.change}: ${row.reason}${row.detail ? ` (${row.detail})` : ""}`,
        );
      const consent = Object.fromEntries(
        recoveryConsentKeys(profile.databasePath).map((row) => [row.key, row.value]),
      );
      if (
        consent.hardcover_recovery_device_account !== String(accounts.a.id) ||
        consent.hardcover_recovery_target_account !== String(accounts.b.id) ||
        !consent.hardcover_recovery_consented_at
      ) {
        throw new Error(`unexpected consent record: ${JSON.stringify(consent)}`);
      }
      return `progress: ${progress}; report: ${done}; skipped: ${skipReasons.join(" | ") || "none"}`;
    });

    await step("verify remote entries on account B (statuses and undated reads)", async () => {
      const userBooks = await remoteUserBooks(tokens.b, bookIds);
      if (userBooks.length !== 2)
        throw new Error(`expected 2 user_books on B, found ${userBooks.length}`);
      const byBook = new Map(userBooks.map((row) => [row.book_id, row]));
      const finished = byBook.get(picked.finished.bookId);
      const reading = byBook.get(picked.reading.bookId);
      if (!statusMatches(finished, "read", "read"))
        throw new Error(`finished book status: ${JSON.stringify(finished?.user_book_status)}`);
      if (!statusMatches(reading, "currently reading", "reading"))
        throw new Error(`reading book status: ${JSON.stringify(reading?.user_book_status)}`);
      for (const [name, row] of [
        ["finished", finished],
        ["reading", reading],
      ]) {
        for (const read of row.user_book_reads ?? []) {
          if (read.started_at !== null || read.finished_at !== null)
            throw new Error(`${name} read has dates: ${JSON.stringify(read)}`);
        }
      }
      const expectedPages = Math.min(
        Math.max(1, Math.round((50 / 100) * picked.reading.pages)),
        Math.max(1, picked.reading.pages - 1),
      );
      const reads = reading.user_book_reads ?? [];
      if (!reads.some((read) => read.progress_pages === expectedPages)) {
        throw new Error(
          `expected a read with progress_pages ${expectedPages}; got ${JSON.stringify(reads)}`,
        );
      }
      const all = await listUserBooks(tokens.b);
      if (all.length !== 2)
        throw new Error(`account B should hold 2 books after recovery, found ${all.length}`);
      return `Read + Currently Reading @${expectedPages}p, reads undated`;
    });

    await step(
      "local state and sync consent unchanged; settings shows active consent",
      async () => {
        const page = state.page;
        if (localSnapshot(profile.databasePath, { withoutRecovery: true }) !== localBefore) {
          throw new Error("local state changed during recovery outside the recovery keys");
        }
        await page.getByTestId("hardcover-rebuild-close").click();
        await page
          .getByTestId("hardcover-rebuild-dialog")
          .waitFor({ state: "detached", timeout: 15000 })
          .catch(() => {});
        await revealControl(page, "hardcover-recovery-consent");
        const text = (
          (await page.getByTestId("hardcover-recovery-consent").textContent()) ?? ""
        ).trim();
        if (!text.includes("Hands-off recovery for this account pair is allowed."))
          throw new Error(`settings consent copy missing: ${text}`);
        const syncState = (
          (await page
            .getByTestId("hardcover-sync-state")
            .textContent()
            .catch(() => "")) ?? ""
        ).trim();
        if (!syncState.includes("Future-only sync is on."))
          throw new Error(`sync-choice consent changed: ${syncState}`);
        await screenshot(page, profile, "04-settings-consent.png");
        return "local snapshot identical; recovery consent and future-only sync both shown";
      },
    );

    await step("repeat switch to the same pair reuses consent without ask or writes", async () => {
      const page = state.page;
      await page.getByTestId("hardcover-sign-out").click();
      await page.getByTestId("hardcover-sign-in").waitFor({ state: "visible", timeout: 30000 });
      await closeApp(state);
      const remoteBefore = JSON.stringify(await remoteUserBooks(tokens.b, bookIds));
      const next = await launchApp(profile, tokenBlobs.b, state);
      await sleep(5000);
      if ((await next.getByTestId("hardcover-rebuild-dialog").count()) > 0)
        throw new Error("comparison opened on a repeat switch with live consent");
      if ((await next.getByTestId("hardcover-recovery-consent-ask").count()) > 0)
        throw new Error("consent ask shown on a repeat switch with live consent");
      const remoteAfter = JSON.stringify(await remoteUserBooks(tokens.b, bookIds));
      if (remoteAfter !== remoteBefore) throw new Error("repeat switch wrote to account B");
      return "no ask; no further writes";
    });

    await step("revoke recovery consent in settings", async () => {
      const page = state.page;
      await openHardcoverSettings(page);
      await revealControl(page, "hardcover-recovery-revoke");
      await page.getByTestId("hardcover-recovery-revoke").click();
      await waitUntilGone(page, "hardcover-recovery-consent");
      const keys = recoveryConsentKeys(profile.databasePath).map((row) => row.key);
      if (keys.some((key) => key !== "hardcover_recovery_dirty_reads"))
        throw new Error(`consent keys remain: ${JSON.stringify(keys)}`);
      await screenshot(page, profile, "05-settings-revoked.png");
      await closeApp(state);
      return "consent removed";
    });

    await step("relaunch with consent revoked asks again", async () => {
      const page = await launchApp(profile, tokenBlobs.b, state);
      await page
        .getByTestId("hardcover-rebuild-dialog")
        .waitFor({ state: "visible", timeout: 60000 });
      await page
        .getByTestId("hardcover-recovery-consent-ask")
        .waitFor({ state: "visible", timeout: 30000 });
      await screenshot(page, profile, "06-revoked-asks-again.png");
      await page.getByTestId("hardcover-rebuild-close").click();
      await page
        .getByTestId("hardcover-rebuild-dialog")
        .waitFor({ state: "detached", timeout: 15000 })
        .catch(() => {});
      return "consent ask shown again";
    });

    report.result = "pass";
  } catch (error) {
    report.error = error.message;
    if (state.page) await screenshot(state.page, profile, "99-failure.png");
  } finally {
    await closeApp(state);
    try {
      const removedA = await wipeLibrary(tokens.a);
      const removedB = await wipeLibrary(tokens.b);
      const remaining = {
        a: (await listUserBooks(tokens.a)).length,
        b: (await listUserBooks(tokens.b)).length,
      };
      report.cleanup = { removedA, removedB, remaining };
      if (remaining.a !== 0 || remaining.b !== 0)
        throw new Error(`cleanup left books: A=${remaining.a}, B=${remaining.b}`);
      console.log(`[live-uat] cleanup: removed A=${removedA}, B=${removedB}; both libraries empty`);
    } catch (error) {
      report.cleanup = { error: error.message };
      if (report.error === null) {
        report.error = `cleanup failed: ${error.message}`;
        report.result = "fail";
      }
      console.error(`[live-uat] cleanup failed: ${error.message}`);
    }
  }

  fs.writeFileSync(
    path.join(profile.artifactsDir, "summary.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  const lines = [
    `# Hardcover live UAT ${report.runId}`,
    "",
    `Result: ${report.result}`,
    `Accounts: A=@${accounts.a.username} (#${accounts.a.id}) -> B=@${accounts.b.username} (#${accounts.b.id})`,
    "",
    "| Step | Result | Detail |",
    "| --- | --- | --- |",
    ...report.steps.map(
      (entry) => `| ${entry.name} | ${entry.status} | ${entry.detail.replace(/\|/g, "\\|")} |`,
    ),
    "",
    `Cleanup: ${JSON.stringify(report.cleanup)}`,
    ...(report.error ? ["", `Error: ${report.error}`] : []),
    "",
  ];
  fs.writeFileSync(path.join(profile.artifactsDir, "summary.md"), lines.join("\n"));
  if (report.result === "pass") fs.rmSync(profile.scratch, { recursive: true, force: true });
  else console.error(`[live-uat] profile kept for debugging: ${profile.scratch}`);
  console.log(
    `[live-uat] result: ${report.result}; summary: ${path.join(profile.artifactsDir, "summary.md")}`,
  );
  process.exitCode = report.result === "pass" ? 0 : 1;
}

async function waitUntilText(page, testId, expected, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const text = (
      (await page
        .getByTestId(testId)
        .textContent()
        .catch(() => "")) ?? ""
    ).trim();
    if (text.includes(expected)) return;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${testId} to contain "${expected}"`);
}

async function waitUntilGone(page, testId, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await page.getByTestId(testId).count()) === 0) return;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${testId} to disappear`);
}

main().catch((error) => {
  console.error(`[live-uat] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
