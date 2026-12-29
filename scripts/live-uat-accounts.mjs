/** Two-account hold, sync-choice and owner-return isolation on two real accounts. */
import {
  closeApp,
  credentialsJson,
  enableHardcover,
  encryptWithSafeStorage,
  launchApp,
  listUserBooks,
  openHardcoverSettings,
  signedInAs,
  syncMetaValue,
} from "./hardcover-live-uat-support.mjs";
import {
  bookByTitle,
  closeSettings,
  ensureLibrary,
  graphql,
  openAndCloseReader,
  openBook,
  openViaPasteLink,
  pendingProgress,
  pickCatalogSet,
  remoteForBook,
  remoteStatus,
  remoteVerified,
  saveLocalProgress,
  setHardcoverSwitch,
  seedDerivedEpubs,
  sleep,
  waitDrained,
  waitUntil,
} from "./live-uat-helpers.mjs";

async function signInAndBind(page, profile, account) {
  await openHardcoverSettings(page);
  await setHardcoverSwitch(page, profile.databasePath, true);
  await page.reload();
  await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
  await openHardcoverSettings(page);
  await signedInAs(page, account.username);
  await waitUntil(
    () => syncMetaValue(profile.databasePath, "hardcover_account_id") === String(account.id),
    { timeout: 45000, label: `binding to ${account.id}` },
  );
  await closeSettings(page);
}

async function closeAutoComparison(page) {
  const dialog = page.getByTestId("hardcover-rebuild-dialog");
  await dialog.waitFor({ state: "visible", timeout: 60000 });
  await page.getByTestId("hardcover-rebuild-close").click();
  await dialog.waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
}

export async function runIsolation(ctx) {
  const { tokens, accounts, profile, state, step } = ctx;
  const catalog = await pickCatalogSet(tokens.a, 2);
  seedDerivedEpubs(profile, [
    { localTitle: "Qzxv IsoOne", file: "iso-one.epub", isbn13: null, author: "Iso" },
    { localTitle: "Qzxv IsoTwo", file: "iso-two.epub", isbn13: null, author: "Iso" },
  ]);

  let blobs;
  let bookOne;
  let bookTwo;
  await step("seed library and sign in account A bound to this device", async () => {
    await launchApp(profile, null, state);
    blobs = {
      a: await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a)),
      b: await encryptWithSafeStorage(state.app, credentialsJson(accounts.b, tokens.b)),
    };
    await closeApp(state);
    const page = await launchApp(profile, blobs.a, state);
    await signInAndBind(page, profile, accounts.a);
    await openViaPasteLink(page, "Qzxv IsoOne", catalog[0].slug);
    await openViaPasteLink(page, "Qzxv IsoTwo", catalog[1].slug);
    bookOne = await bookByTitle(page, "Qzxv IsoOne");
    bookTwo = await bookByTitle(page, "Qzxv IsoTwo");
    await saveLocalProgress(page, bookOne.id, 40);
    await openAndCloseReader(page, "Qzxv IsoOne");
    await waitUntil(
      async () => {
        const row = await remoteForBook(tokens.a, catalog[0].bookId);
        return row && remoteStatus(row) === "Currently Reading" ? row : null;
      },
      { timeout: 60000, label: "initial 40% synced to account A" },
    );
    await saveLocalProgress(page, bookOne.id, 65);
    await saveLocalProgress(page, bookTwo.id, 25);
    await closeApp(state);
    return "A synced 40%; A-bound 65% and 25% turns left queued before the switch";
  });

  await step("account B is held: writes never reach B and Settings offers the choice", async () => {
    const page = await launchApp(profile, blobs.b, state);
    await closeAutoComparison(page);
    await openHardcoverSettings(page);
    await waitUntil(
      async () => (await page.getByTestId("hardcover-sync-choice").count()) > 0 || null,
      { timeout: 45000, label: "sync-choice section for different_account" },
    );
    await closeSettings(page);
    await saveLocalProgress(page, bookTwo.id, 30);
    await openAndCloseReader(page, "Qzxv IsoTwo");
    await sleep(6000);
    if ((await listUserBooks(tokens.b)).length !== 0) {
      throw new Error("held session wrote a book to account B");
    }
    await openHardcoverSettings(page);
    await page.getByTestId("hardcover-sync-pause").click();
    await page
      .getByTestId("hardcover-sync-state")
      .filter({ hasText: "Syncing is paused" })
      .waitFor({
        timeout: 15000,
        state: "visible",
      });
    await closeSettings(page);
    await saveLocalProgress(page, bookTwo.id, 35);
    await openAndCloseReader(page, "Qzxv IsoTwo");
    await sleep(6000);
    if ((await listUserBooks(tokens.b)).length !== 0) {
      throw new Error("paused choice allowed a write to account B");
    }
    if (syncMetaValue(profile.databasePath, "hardcover_sync_choice") !== "paused") {
      throw new Error("paused sync choice not persisted");
    }
    return "undecided hold and paused choice both kept B at zero books";
  });

  await step(
    "future-only choice drops pre-cutoff backlog on restart and syncs only new turns to B",
    async () => {
      const page = state.page ?? (await launchApp(profile, blobs.b, state));
      await openHardcoverSettings(page);
      await page.getByTestId("hardcover-sync-future").click();
      await page
        .getByTestId("hardcover-sync-state")
        .filter({ hasText: "Future-only sync is on." })
        .waitFor({
          state: "visible",
          timeout: 15000,
        });
      await closeSettings(page);
      await closeApp(state);
      const restarted = await launchApp(profile, blobs.b, state);
      await closeAutoComparison(restarted);
      await sleep(8000);
      if ((await listUserBooks(tokens.b)).length !== 0) {
        throw new Error("pre-consent backlog leaked to B after future-only restart");
      }
      if (pendingProgress(profile.databasePath).length !== 2) {
        throw new Error("pre-consent pending rows were not kept locally");
      }

      await saveLocalProgress(restarted, bookTwo.id, 50);
      await openAndCloseReader(restarted, "Qzxv IsoTwo");
      const onB = await waitUntil(
        async () => {
          const row = await remoteForBook(tokens.b, catalog[1].bookId);
          const open = (row?.user_book_reads ?? []).filter((r) => r.finished_at === null);
          return row && open.length === 1 && (open[0].progress_pages ?? 0) > 0 ? row : null;
        },
        { timeout: 60000, label: "post-consent turn synced to B" },
      );
      if ((await remoteForBook(tokens.b, catalog[0].bookId)) !== null) {
        throw new Error("IsoOne backlog leaked to B");
      }
      await closeApp(state);
      return `B received only the post-cutoff turn (user_book ${onB.id} at ${onB.user_book_reads[0].progress_pages}p)`;
    },
  );

  await step(
    "returning to owner A releases only A's held queue and never touches B's entries",
    async () => {
      const page = await launchApp(profile, blobs.a, state);
      await signInAndBind(page, profile, accounts.a);
      await waitDrained(profile.databasePath, bookOne.bookUid, "A's held queue row acknowledged");
      const onA = await remoteVerified(
        tokens.a,
        catalog[0].bookId,
        (r) => (r.user_book_reads ?? []).some((x) => (x.progress_pages ?? 0) > 0),
        "IsoOne position present on A after owner return",
      );
      const bBooks = await listUserBooks(tokens.b);
      if (bBooks.length !== 1 || bBooks[0].book_id !== catalog[1].bookId) {
        throw new Error(`B library after isolation = ${JSON.stringify(bBooks)}`);
      }
      await ensureLibrary(page);
      return `A received its held IsoOne turn (${onA.user_book_reads.length} reads); B holds only its own 1 book (id ${bBooks[0].book_id}), never IsoOne`;
    },
  );
}
