/** Switch off/on and sign-out/in cache retention journey on a real account. */
import {
  closeApp,
  credentialsJson,
  enableHardcover,
  encryptWithSafeStorage,
  launchApp,
  openHardcoverSettings,
  signedInAs,
  syncMetaValue,
} from "./hardcover-live-uat-support.mjs";
import {
  bookByTitle,
  closeSettings,
  ensureLibrary,
  openBook,
  openViaPasteLink,
  pendingProgress,
  pickCatalogSet,
  providerLink,
  remoteForBook,
  remoteVerified,
  saveLocalProgress,
  seedDerivedEpubs,
  sleep,
  waitDrained,
  waitUntil,
} from "./live-uat-helpers.mjs";

/** Runs switch off/on and sign-out/in checks with one matched book. */
export async function runLifecycle(ctx) {
  const { tokens, accounts, profile, state, step } = ctx;
  const catalog = await pickCatalogSet(tokens.a, 1);
  const target = catalog[0];
  seedDerivedEpubs(profile, [
    { localTitle: "Qzxv SwitchLife", file: "switch-life.epub", isbn13: null, author: "Switch" },
  ]);
  const title = "Qzxv SwitchLife";

  let tokenBlob;
  let book;
  await step("sign in A and match one book via paste link (unshelved on A)", async () => {
    await launchApp(profile, null, state);
    tokenBlob = await encryptWithSafeStorage(state.app, credentialsJson(accounts.a, tokens.a));
    await closeApp(state);
    const page = await launchApp(profile, tokenBlob, state);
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
    await closeSettings(page);
    await openViaPasteLink(page, title, target.slug);
    book = await bookByTitle(page, title);
    if ((await remoteForBook(tokens.a, target.bookId)) !== null) {
      throw new Error("paste-link match unexpectedly shelved the book on A");
    }
    return "linked and unshelved on A";
  });

  await step(
    "Hardcover switch off stops auto-shelving a new progress turn across restart",
    async () => {
      const page = state.page;
      await openHardcoverSettings(page);
      const toggle = page.getByTestId("hardcover-enabled");
      if (await toggle.isChecked()) await toggle.click();
      await waitUntil(
        async () =>
          (await toggle.getAttribute("aria-checked")) === "false" &&
          syncMetaValue(profile.databasePath, "hardcover_enabled") === "0",
        { timeout: 30000, label: "switch off persisted" },
      );
      await closeSettings(page);

      await saveLocalProgress(page, book.id, 33);
      await closeApp(state);
      const off = await launchApp(profile, tokenBlob, state);
      await openBook(off, title, { hardcover: false });
      if ((await off.getByTestId("hardcover-section").count()) !== 0) {
        throw new Error("Hardcover section rendered while switch is off");
      }
      await ensureLibrary(off);
      await sleep(6000);
      if ((await remoteForBook(tokens.a, target.bookId)) !== null) {
        throw new Error("a remote entry was created while Hardcover switch was off");
      }
      if (!pendingProgress(profile.databasePath).some((row) => row.book_uid === book.bookUid)) {
        throw new Error("progress queued while off was unexpectedly acked");
      }
      await closeApp(state);
      return "switch off + restart: no surfaces, no remote shelf write, progress row held locally";
    },
  );

  await step(
    "switching back on drains the held turn to A and preserves position intent",
    async () => {
      const on = await launchApp(profile, tokenBlob, state);
      await openHardcoverSettings(on);
      await enableHardcover(on);
      await on.reload();
      await on.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
      await openHardcoverSettings(on);
      await signedInAs(on, accounts.a.username);
      await closeSettings(on);
      await waitDrained(
        profile.databasePath,
        book.bookUid,
        "held turn drained after switch on",
        120000,
      );
      const row = await remoteVerified(
        tokens.a,
        target.bookId,
        (r) => (r.user_book_reads ?? []).some((x) => (x.progress_pages ?? 0) > 0),
        "remote entry with synced position after switch on",
      );
      await closeApp(state);
      const pages = row.user_book_reads[0].progress_pages;
      return `held progress synced after re-enabling (${pages}p on ${row.user_book_status?.status})`;
    },
  );

  await step(
    "sign out clears session token but keeps matches; re-authentication restores surfaces",
    async () => {
      const page = await launchApp(profile, tokenBlob, state);
      await openHardcoverSettings(page);
      await signedInAs(page, accounts.a.username);
      await page.getByTestId("hardcover-sign-out").click();
      await page.getByTestId("hardcover-sign-in").waitFor({ state: "visible", timeout: 30000 });
      if (!providerLink(profile.databasePath, book.bookUid)) {
        throw new Error("sign-out removed the local provider link");
      }
      const remoteAfterSignOut = await remoteForBook(tokens.a, target.bookId);
      if (remoteAfterSignOut === null)
        throw new Error("sign-out removed the remote Hardcover entry");
      await closeApp(state);

      const again = await launchApp(profile, tokenBlob, state);
      await openHardcoverSettings(again);
      await signedInAs(again, accounts.a.username);
      await closeSettings(again);
      await openBook(again, title);
      const remoteTitle = (
        (await again.getByTestId("hardcover-section-title").textContent()) ?? ""
      ).trim();
      if (remoteTitle !== target.title) {
        throw new Error(`match missing after re-auth: "${remoteTitle}" vs "${target.title}"`);
      }
      return "sign-out kept link and remote shelf; re-auth showed the matched section again";
    },
  );
}
