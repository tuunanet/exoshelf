/** Later daily journeys: site-side guards, removal, metadata and switch lifecycle. */
import fs from "node:fs";
import path from "node:path";

import {
  closeApp,
  enableHardcover,
  launchApp,
  openHardcoverSettings,
  screenshot,
  signedInAs,
  statusMatches,
} from "./hardcover-live-uat-support.mjs";
import {
  bookByTitle,
  closeSettings,
  ensureLibrary,
  expectedLastPage,
  expectedReadingPage,
  getMatchState,
  graphql,
  openAndCloseReader,
  openBook,
  openViaPasteLink,
  pendingProgress,
  providerLink,
  pushPercentQuiet,
  remoteForBook,
  remoteVerified,
  saveLocalProgress,
  waitCache,
  waitDrained,
  sleep,
  waitUntil,
} from "./live-uat-helpers.mjs";

const localTitle = (key) => `Qzxv ${key}`;

function expectStatus(row, label) {
  if (
    (row?.user_book_status?.status ?? "").toLowerCase() !== label.toLowerCase() &&
    !statusMatches(row, label.toLowerCase(), label.toLowerCase())
  ) {
    throw new Error(
      `expected remote status ${label}, got ${JSON.stringify(row?.user_book_status)}`,
    );
  }
}

async function localPercent(page, bookId) {
  const row = await page.evaluate(
    (id) => window.exoshelf.invoke("get_reading_progress", { bookId: id }),
    bookId,
  );
  return row?.progressPercent ?? null;
}

/** Runs the second half of the daily scenario on the already signed-in session. */
export async function runDailyEdgeSteps(ctx, { catalog, tokenBlobA }) {
  const { tokens, accounts, profile, state, step } = ctx;

  await step("site-side Paused, DNF and Read statuses survive local progress pushes", async () => {
    const page = state.page;
    await openViaPasteLink(page, localTitle("Epsilon"), catalog[4].slug);
    const book = await bookByTitle(page, localTitle("Epsilon"));
    const ms = await getMatchState(page, book.bookUid);
    const pages = expectedLastPage(ms) ?? catalog[4].pages;
    const page20 = expectedReadingPage(20, pages);
    await pushPercentQuiet(ctx, book, 20);
    const initial = await remoteVerified(
      tokens.a,
      catalog[4].bookId,
      (r) =>
        r.user_book_status?.status === "Currently Reading" &&
        (r.user_book_reads ?? []).some(
          (x) => x.finished_at === null && x.progress_pages === page20,
        ),
      `initial Currently Reading at ${page20}p`,
    );
    const ubId = initial.id;
    const outcomes = [];
    for (const [statusId, label, percent] of [
      [4, "Paused", 45],
      [5, "Did Not Finish", 60],
      [3, "Read", 70],
    ]) {
      await graphql(
        tokens.a,
        "mutation SetSiteStatus($id: Int!, $status: Int!) { update_user_book(id: $id, object: { status_id: $status }) { id error } }",
        { id: ubId, status: statusId },
      );
      await sleep(2000);
      const expectedPage = expectedReadingPage(percent, pages);
      await pushPercentQuiet(ctx, book, percent);
      const after = await remoteVerified(
        tokens.a,
        catalog[4].bookId,
        (r) => (r.user_book_reads ?? []).some((x) => x.progress_pages === expectedPage),
        `${percent}% remote position (${expectedPage}p)`,
      );
      expectStatus(after, label);
      if ((await localPercent(page, book.id)) !== percent) {
        throw new Error(`site status ${label} changed local progress`);
      }
      outcomes.push(`${label}@${percent}%`);
    }
    return `statuses preserved and positions sent: ${outcomes.join(", ")}`;
  });

  await step(
    "deliberate site-side removal suppresses re-shelving, holds progress, and clears on re-shelf",
    async () => {
      const page = state.page;
      const book = await bookByTitle(page, localTitle("Epsilon"));
      const before = await remoteForBook(tokens.a, catalog[4].bookId);
      await graphql(
        tokens.a,
        "mutation RemoveBook($id: Int!) { delete_user_book(id: $id) { id } }",
        {
          id: before.id,
        },
      );
      await sleep(2000);
      await openBook(page, localTitle("Epsilon"));
      await page
        .getByTestId("hardcover-section-status-note")
        .filter({ hasText: "Removed from your Hardcover library" })
        .waitFor({ state: "visible", timeout: 45000 });

      await saveLocalProgress(page, book.id, 75);
      await openAndCloseReader(page, localTitle("Epsilon"));
      await sleep(8000);
      if ((await remoteForBook(tokens.a, catalog[4].bookId)) !== null) {
        throw new Error("removed-on-site book was automatically re-shelved");
      }
      const held = pendingProgress(profile.databasePath).find(
        (row) => row.book_uid === book.bookUid,
      );
      if (!held) throw new Error("suppressed position was not held in the pending queue");

      await openBook(page, localTitle("Epsilon"));
      await page.getByTestId("hardcover-section-status-select").selectOption("reading");
      await waitCache(
        profile.databasePath,
        book.bookUid,
        (entry) => entry.status === "Currently Reading" && entry.removedOnSite === false,
        "cached re-shelved Currently Reading",
      );
      await waitDrained(
        profile.databasePath,
        book.bookUid,
        "held position drained after re-shelving",
      );
      return "no re-shelf while removed, position held, re-shelf flushed held position";
    },
  );

  await step(
    "Update from Hardcover applies metadata overrides without editing the file or remote shelf",
    async () => {
      const page = state.page;
      await openViaPasteLink(page, localTitle("Zeta"), catalog[5].slug);
      const remoteBefore = await remoteForBook(tokens.a, catalog[5].bookId);
      const filePath = path.join(profile.libraryDir, "qzxv-zeta.epub");
      const bytesBefore = fs.readFileSync(filePath);
      await page.getByTestId("detail-tab-metadata").click();
      await page.getByTestId("metadata-panel-hardcover").click();
      await page
        .getByTestId("hardcover-compare-dialog")
        .waitFor({ state: "visible", timeout: 30000 });
      await page
        .getByTestId("hardcover-compare-remote-title")
        .waitFor({ state: "visible", timeout: 30000 });
      await page.getByTestId("hardcover-compare-check-title").click();
      await page.getByTestId("hardcover-compare-apply").click();
      await page
        .getByTestId("hardcover-compare-dialog")
        .waitFor({ state: "detached", timeout: 30000 });
      await page.getByTestId("metadata-title").waitFor({ state: "visible", timeout: 15000 });
      const applied = await page.getByTestId("metadata-title").inputValue();
      if (applied !== catalog[5].title) throw new Error(`metadata title override was "${applied}"`);
      if (!fs.readFileSync(filePath).equals(bytesBefore))
        throw new Error("book file bytes changed");
      const remoteAfter = await remoteForBook(tokens.a, catalog[5].bookId);
      if (JSON.stringify(remoteBefore) !== JSON.stringify(remoteAfter)) {
        throw new Error("metadata apply mutated the remote library entry");
      }
      await ensureLibrary(page);
      await screenshot(page, profile, "daily-10-metadata-applied.png");
      return `title override applied ("${applied}"); file and remote entry unchanged`;
    },
  );

  await step(
    "switch off blocks progress writes; switch on syncs them; sign out keeps local matches",
    async () => {
      const page = state.page;
      await openHardcoverSettings(page);
      const toggle = page.getByTestId("hardcover-enabled");
      if (await toggle.isChecked()) await toggle.click();
      await waitUntil(async () => (await toggle.getAttribute("aria-checked")) === "false" || null, {
        timeout: 30000,
        label: "switch off",
      });
      await closeSettings(page);

      const lumen = await bookByTitle(page, localTitle("Beta"));
      const remoteBefore = await remoteForBook(tokens.a, catalog[1].bookId);
      await saveLocalProgress(page, lumen.id, 88);
      await closeApp(state);
      const next = await launchApp(profile, tokenBlobA, state);
      await openBook(next, localTitle("Beta"), { hardcover: false });
      if ((await next.getByTestId("hardcover-section").count()) !== 0) {
        throw new Error("Hardcover section rendered while switch is off");
      }
      await ensureLibrary(next);
      await sleep(5000);
      const remoteOff = await remoteForBook(tokens.a, catalog[1].bookId);
      if (
        JSON.stringify(remoteOff.user_book_reads) !== JSON.stringify(remoteBefore.user_book_reads)
      ) {
        throw new Error("remote position changed while Hardcover switch was off");
      }
      if (!pendingProgress(profile.databasePath).some((row) => row.book_uid === lumen.bookUid)) {
        throw new Error("switch-off progress was unexpectedly acked");
      }

      await closeApp(state);
      const on = await launchApp(profile, tokenBlobA, state);
      await openHardcoverSettings(on);
      await enableHardcover(on);
      await on.reload();
      await on.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
      await openHardcoverSettings(on);
      await signedInAs(on, accounts.a.username);
      await closeSettings(on);
      await waitUntil(
        () =>
          !pendingProgress(profile.databasePath).some((row) => row.book_uid === lumen.bookUid) ||
          null,
        { timeout: 60000, label: "pending turn drained after switching Hardcover back on" },
      );

      await openHardcoverSettings(on);
      await on.getByTestId("hardcover-sign-out").click();
      await on.getByTestId("hardcover-sign-in").waitFor({ state: "visible", timeout: 30000 });
      if (!providerLink(profile.databasePath, lumen.bookUid)) {
        throw new Error("sign-out removed the local provider link");
      }
      await closeApp(state);
      const again = await launchApp(profile, tokenBlobA, state);
      await openHardcoverSettings(again);
      await signedInAs(again, accounts.a.username);
      await closeSettings(again);
      await openBook(again, localTitle("Beta"));
      const titleAfter = (await again.getByTestId("hardcover-section-title").textContent()) ?? "";
      if (titleAfter.trim() !== catalog[1].title) {
        throw new Error(`match missing after sign-out/in cycle: "${titleAfter.trim()}"`);
      }
      return "switch-off zero position write, switch-on flush, sign-out kept links and re-auth restored UI";
    },
  );
}
