/** Daily Hardcover journeys and edge cases on a single real account. */

import {
  closeApp,
  credentialsJson,
  enableHardcover,
  encryptWithSafeStorage,
  launchApp,
  openHardcoverSettings,
  signedInAs,
  statusMatches,
  syncMetaValue,
} from "./hardcover-live-uat-support.mjs";
import {
  bookByTitle,
  closeSettings,
  ensureMatchForms,
  expectedLastPage,
  expectedReadingPage,
  getMatchState,
  graphql,
  listLocalBooks,
  openBook,
  openViaPasteLink,
  waitCache,
  waitDrained,
  pickCatalogSet,
  providerLink,
  pushPercentQuiet,
  remoteForBook,
  remoteVerified,
  remoteStatus,
  saveLocalProgress,
  seedDerivedEpubs,
  sleep,
  showAllBooks,
  waitUntil,
} from "./live-uat-helpers.mjs";
import { runDailyEdgeSteps } from "./live-uat-daily-edge.mjs";

export const TODAY = () => new Date().toISOString().slice(0, 10);
export const localTitle = (key) => `Qzxv ${key}`;

export function expectStatus(row, label) {
  if (!statusMatches(row, label.toLowerCase(), label.toLowerCase().replace(/\s+/g, "_"))) {
    if ((remoteStatus(row) ?? "").toLowerCase() !== label.toLowerCase()) {
      throw new Error(`expected remote status ${label}, got ${remoteStatus(row)}`);
    }
  }
}

export async function localPercent(page, bookId) {
  const row = await page.evaluate(
    (id) => window.exoshelf.invoke("get_reading_progress", { bookId: id }),
    bookId,
  );
  return row?.progressPercent ?? null;
}

async function sectionError(page) {
  const locator = page.getByTestId("hardcover-section-error");
  if ((await locator.count()) === 0) return null;
  const text = (await locator.textContent().catch(() => "")) ?? "";
  return text.trim() || null;
}

export async function runDaily(ctx) {
  const { tokens, accounts, profile, state, step } = ctx;
  const catalog = await pickCatalogSet(tokens.a, 6);
  const keys = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"];
  const defs = keys.map((key, index) => ({
    localTitle: localTitle(key),
    file: `qzxv-${key.toLowerCase()}.epub`,
    isbn13: index === 0 ? catalog[0].isbn13 : null,
    author: index === 0 ? catalog[0].author : "Local UAT Author",
  }));
  seedDerivedEpubs(profile, defs);

  let tokenBlobA;
  await step("encrypt token A and import the six-book local library", async () => {
    await launchApp(profile, null, state);
    tokenBlobA = await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a));
    await waitUntil(
      async () => {
        const titles = new Set((await listLocalBooks(state.page)).map((b) => b.title));
        return defs.every((d) => titles.has(d.localTitle));
      },
      { timeout: 60000, label: "all six derived books imported" },
    );
    await closeApp(state);
    return "six distinct local EPUBs imported";
  });

  await step("sign in A with the stored token, enable Hardcover, bind device A", async () => {
    const page = await launchApp(profile, tokenBlobA, state);
    await openHardcoverSettings(page);
    await enableHardcover(page);
    await page.reload();
    await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
    await openHardcoverSettings(page);
    await signedInAs(page, accounts.a.username);
    await waitUntil(
      () => syncMetaValue(profile.databasePath, "hardcover_account_id") === String(accounts.a.id),
      { timeout: 45000, label: "device bound to account A" },
    );
    await closeSettings(page);
    return `bound and verified #${accounts.a.id}`;
  });

  await step("auto-match by ISBN shows facts and creates no remote library entry", async () => {
    const page = state.page;
    await openBook(page, localTitle("Alpha"));
    await waitUntil(
      async () =>
        ((await page.getByTestId("hardcover-section-title").textContent()) ?? "").trim() ===
        catalog[0].title,
      { timeout: 60000, label: "auto-matched title on Overview" },
    );
    if ((await remoteForBook(tokens.a, catalog[0].bookId)) !== null) {
      throw new Error("matching by ISBN inserted a remote library entry");
    }
    const selectValue = await page.getByTestId("hardcover-section-status-select").inputValue();
    if (selectValue !== "") throw new Error(`unshelved select value was "${selectValue}"`);
    return `auto-matched ${catalog[0].bookId} without shelving`;
  });

  await step(
    "Overview sets all five statuses without moving local progress, then rates and picks Read",
    async () => {
      const page = state.page;
      const book = await bookByTitle(page, localTitle("Alpha"));
      const localBefore = await localPercent(page, book.id);
      for (const [slug, label] of [
        ["want_to_read", "Want to Read"],
        ["paused", "Paused"],
        ["dropped", "Did Not Finish"],
        ["reading", "Currently Reading"],
        ["paused", "Paused"],
      ]) {
        await page.getByTestId("hardcover-section-status-select").selectOption(slug);
        await waitCache(
          profile.databasePath,
          book.bookUid,
          (entry) => (entry.status ?? "").toLowerCase() === label.toLowerCase(),
          `cached status ${label}`,
        );
        await remoteVerified(
          tokens.a,
          catalog[0].bookId,
          (r) => r.user_book_status?.status === label,
          `remote status ${label}`,
        );
        await sleep(2500);
        if ((await localPercent(page, book.id)) !== localBefore) {
          throw new Error(`status ${slug} changed local progress`);
        }
        const err = await sectionError(page);
        if (err) throw new Error(`status ${slug} UI error: ${err}`);
      }
      await page.getByTestId("hardcover-rating-4.5").click();
      await waitCache(
        profile.databasePath,
        book.bookUid,
        (entry) => Number(entry.rating) === 4.5 && entry.status === "Paused",
        "cached rating 4.5 on Paused",
      );
      await remoteVerified(
        tokens.a,
        catalog[0].bookId,
        (r) => Number(r.rating) === 4.5 && r.user_book_status?.status === "Paused",
        "remote rating 4.5 with Paused",
      );
      await page.getByTestId("hardcover-section-status-select").selectOption("read");
      await waitUntil(async () => (await localPercent(page, book.id)) === 100 || null, {
        timeout: 15000,
        label: "local progress 100 after Read pick",
      });
      await waitCache(
        profile.databasePath,
        book.bookUid,
        (entry) => entry.status === "Read",
        "cached Read after Read pick",
      );
      await waitDrained(profile.databasePath, book.bookUid, "finish push drained after Read pick");
      const entry = await remoteVerified(
        tokens.a,
        catalog[0].bookId,
        (r) => r.user_book_status?.status === "Read",
        "remote Read after Read pick",
      );
      if (entry.user_book_reads.length !== 1) {
        throw new Error(`Read pick left ${entry.user_book_reads.length} reads, expected 1`);
      }
      return "all five statuses, rating preserved status, Read pick = 1 read at 100%";
    },
  );

  await step(
    "paste-link matching validates links and does not shelf; unshelved rating inserts Want to Read",
    async () => {
      const page = state.page;
      const betaBook = await bookByTitle(page, localTitle("Beta"));
      await ensureMatchForms(page, localTitle("Beta"));
      await page.getByTestId("hardcover-paste-url").fill("https://example.com/not-a-book");
      await page.getByTestId("hardcover-paste-submit").click();
      await page.getByTestId("hardcover-paste-error").waitFor({ state: "visible", timeout: 15000 });
      await page
        .getByTestId("hardcover-paste-url")
        .fill(`https://hardcover.app/books/${catalog[1].slug}`);
      await page.getByTestId("hardcover-paste-submit").click();
      await waitUntil(
        async () =>
          (
            (await page
              .getByTestId("hardcover-section-title")
              .textContent()
              .catch(() => "")) ?? ""
          ).trim() === catalog[1].title,
        { timeout: 45000, label: "pasted link matched" },
      );
      if ((await remoteForBook(tokens.a, catalog[1].bookId)) !== null) {
        throw new Error("paste-link match inserted a remote entry");
      }
      await page
        .getByTestId("hardcover-rating-disclosure")
        .waitFor({ state: "visible", timeout: 15000 });
      await page.getByTestId("hardcover-rating-4").click();
      await waitCache(
        profile.databasePath,
        betaBook.bookUid,
        (entry) => Number(entry.rating) === 4 && entry.status === "Want to Read",
        "cached unshelved rating 4 as WTR",
      );
      let row = await remoteVerified(
        tokens.a,
        catalog[1].bookId,
        (r) => Number(r.rating) === 4 && r.user_book_status?.status === "Want to Read",
        "remote WTR rating 4",
      );
      await page.getByTestId("hardcover-rating-clear").click();
      await waitCache(
        profile.databasePath,
        betaBook.bookUid,
        (entry) => entry.rating === null && entry.status === "Want to Read",
        "cached rating cleared on WTR",
      );
      row = await remoteVerified(
        tokens.a,
        catalog[1].bookId,
        (r) => r.rating === null && r.user_book_status?.status === "Want to Read",
        "remote rating cleared",
      );
      return "invalid URL rejected, paste matched unshelved, rating 4 shelved WTR and cleared cleanly";
    },
  );

  await step(
    "real reader page turn upgrades Want to Read to Currently Reading and syncs position on close",
    async () => {
      const page = state.page;
      const book = await bookByTitle(page, localTitle("Beta"));
      await openBook(page, localTitle("Beta"));
      await page.getByTestId("detail-continue").click();
      const host = page.locator("div[data-epub-host]");
      await host.waitFor({ state: "attached", timeout: 30000 });
      await page.waitForFunction(
        () =>
          document.querySelector("div[data-epub-host]")?.getAttribute("data-epub-state") ===
          "ready",
        undefined,
        { timeout: 30000 },
      );
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      const percent = await waitUntil(
        async () => {
          const value = await localPercent(page, book.id);
          return value !== null && value > 0 && value < 99 ? value : null;
        },
        { timeout: 20000, label: "page turn saved local progress" },
      );
      await page.getByTestId("reader-back").click();
      await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 30000 });
      await waitDrained(profile.databasePath, book.bookUid, "reader close flushed pending turn");
      const row = await remoteVerified(
        tokens.a,
        catalog[1].bookId,
        (r) =>
          remoteStatus(r) === "Currently Reading" &&
          (r.user_book_reads ?? []).some(
            (x) => x.finished_at === null && (x.progress_pages ?? 0) > 0,
          ),
        "remote Currently Reading with position",
      );
      const open = row.user_book_reads.find((r) => r.finished_at === null);
      return `local ${percent.toFixed(1)}% -> ${open.progress_pages}p on Currently Reading`;
    },
  );

  await step(
    "context-menu Mark as Finished closes the existing read once, keeping its start date and last page",
    async () => {
      const page = state.page;
      await ensureMatchForms(page, localTitle("Gamma"));
      await page.getByTestId("hardcover-search-title").fill(catalog[2].title);
      if (catalog[2].author)
        await page.getByTestId("hardcover-search-author").fill(catalog[2].author);
      await page.getByTestId("hardcover-search-submit").click();
      const accept = page.locator('[data-testid^="hardcover-accept-"]').first();
      await accept.waitFor({ state: "visible", timeout: 45000 });
      await accept.click();
      await page.getByTestId("hardcover-section").waitFor({ state: "visible", timeout: 30000 });
      await page
        .getByTestId("hardcover-section-title")
        .waitFor({ state: "visible", timeout: 30000 });
      const book = await bookByTitle(page, localTitle("Gamma"));
      const linked = providerLink(profile.databasePath, book.bookUid);
      if (!linked) throw new Error("manual search match did not store a provider link");
      const remoteId = Number(linked.remote_id);

      const matchState = await getMatchState(page, book.bookUid);
      const pages35 = expectedLastPage(matchState);
      const page35 = expectedReadingPage(35, pages35);
      await pushPercentQuiet(ctx, book, 35);
      const beforeRow = await remoteVerified(
        tokens.a,
        remoteId,
        (r) => {
          const openReads = (r.user_book_reads ?? []).filter((x) => x.finished_at === null);
          return (
            remoteStatus(r) === "Currently Reading" &&
            openReads.length === 1 &&
            openReads[0].progress_pages === page35
          );
        },
        "remote 35% reading state at page " + page35,
      );
      const reading = beforeRow.user_book_reads.find((r) => r.finished_at === null);
      await graphql(
        tokens.a,
        'mutation Backdate($id: Int!) { update_user_book_read(id: $id, object: { started_at: "2026-12-01" }) { error user_book_read { id started_at } } }',
        { id: reading.id },
      );

      await showAllBooks(page);
      const card = page.locator(`[aria-label="${localTitle("Gamma")} (EPUB)"]`).first();
      await card.click({ button: "right" });
      const item = page.getByTestId("context-mark-finished");
      await item.waitFor({ state: "visible", timeout: 15000 });
      await item.click();
      await page
        .getByTestId("context-mark-finished")
        .waitFor({ state: "detached", timeout: 15000 });

      await waitUntil(async () => (await localPercent(page, book.id)) === 100 || null, {
        timeout: 15000,
        label: "local 100 after context-menu finish",
      });
      await waitCache(
        profile.databasePath,
        book.bookUid,
        (entry) => entry.status === "Read",
        "cached Read after Mark as finished",
      );
      await waitDrained(
        profile.databasePath,
        book.bookUid,
        "finish push drained after Mark as finished",
      );
      const finished = await remoteVerified(
        tokens.a,
        remoteId,
        (r) => r.user_book_status?.status === "Read",
        "remote Read after context finish",
      );
      if (finished.user_book_reads.length !== 1) {
        throw new Error(
          `Mark as Finished left ${finished.user_book_reads.length} reads, expected 1`,
        );
      }
      const read = finished.user_book_reads[0];
      const ed = await graphql(
        tokens.a,
        `
          query ($id: Int!) {
            editions(where: { id: { _eq: $id } }, limit: 1) {
              pages
            }
          }
        `,
        {
          id: read.edition_id,
        },
      );
      const pages = ed.editions?.[0]?.pages;
      if (
        read.started_at !== "2026-12-01" ||
        read.finished_at !== TODAY() ||
        (pages !== null && read.progress_pages !== pages)
      ) {
        throw new Error(`unexpected finished read: ${JSON.stringify(read)} pages=${pages}`);
      }

      await showAllBooks(page);
      await card.click({ button: "right" });
      await page.getByTestId("context-mark-finished").waitFor({ state: "visible", timeout: 15000 });
      const label = (await item.textContent())?.trim();
      const disabled = await item.getAttribute("aria-disabled");
      await page.keyboard.press("Escape");
      if (label !== "Finished" || disabled !== "true") {
        throw new Error(`context menu after finish was ${label}, disabled=${disabled}`);
      }
      return `1 read: started ${read.started_at} kept, finished ${read.finished_at}, page ${read.progress_pages}/${pages}`;
    },
  );

  await step(
    "context-menu Mark as Finished on a never-shelved match creates one Read entry with no start date",
    async () => {
      const page = state.page;
      await openViaPasteLink(page, localTitle("Delta"), catalog[3].slug);
      const book = await bookByTitle(page, localTitle("Delta"));
      await showAllBooks(page);
      await page
        .locator(`[aria-label="${localTitle("Delta")} (EPUB)"]`)
        .first()
        .click({ button: "right" });
      await page.getByTestId("context-mark-finished").click();
      await page
        .getByTestId("context-mark-finished")
        .waitFor({ state: "detached", timeout: 15000 });
      await waitUntil(async () => (await localPercent(page, book.id)) === 100 || null, {
        timeout: 15000,
        label: "local 100 on Delta finish",
      });
      await waitCache(
        profile.databasePath,
        book.bookUid,
        (entry) => entry.status === "Read",
        "cached Read on Delta",
      );
      await waitDrained(profile.databasePath, book.bookUid, "Delta finish push drained");
      const row = await remoteVerified(
        tokens.a,
        catalog[3].bookId,
        (r) => r.user_book_status?.status === "Read",
        "Delta remote Read",
      );
      if (row.user_book_reads.length !== 1) {
        throw new Error(`unshelved finish produced ${row.user_book_reads.length} reads`);
      }
      const read = row.user_book_reads[0];
      if (read.started_at !== null || read.finished_at !== TODAY() || !(read.progress_pages > 0)) {
        throw new Error(`unshelved finish read unexpected: ${JSON.stringify(read)}`);
      }
      if ((await localPercent(page, book.id)) !== 100) throw new Error("local progress not 100");
      return `1 read finished ${read.finished_at} at ${read.progress_pages}p, started_at null`;
    },
  );

  await runDailyEdgeSteps(ctx, { catalog, tokenBlobA });
}
