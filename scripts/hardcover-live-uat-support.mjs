/** Support module for scripts/hardcover-live-uat.mjs. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SEEDED_BOOKS = { finished: "A Minimal Book", reading: "A Minimal Manual" };
const API = "https://api.hardcover.app/v1/graphql";
const BOOK_SEARCHES = [
  "Moby Dick",
  "Dune",
  "Pride and Prejudice",
  "The Great Gatsby",
  "Frankenstein",
];
const TABLES = {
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

const e2eRequire = createRequire(path.join(repoRoot, "e2e", "package.json"));
const { _electron: electron } = e2eRequire("playwright");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseArgs(argv) {
  let tokensPath = process.env.HARDCOVER_UAT_TOKENS;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--tokens") tokensPath = argv[++index];
    else if (argv[index] === "--help" || argv[index] === "-h") {
      console.log("usage: node scripts/hardcover-live-uat.mjs [--tokens <tokens.json>]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${argv[index]}`);
    }
  }
  return {
    tokensPath: tokensPath ?? path.join(os.homedir(), ".config", "exoshelf-uat", "tokens.json"),
  };
}

export function loadTokens(tokensPath) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(tokensPath, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read tokens file ${tokensPath}: ${error.message}. Expected JSON {"a":"...","b":"..."}`,
    );
  }
  const tokens = {};
  for (const key of ["a", "b"]) {
    const value = raw?.[key];
    if (typeof value !== "string" || value.trim() === "")
      throw new Error(`tokens file ${tokensPath} lacks a non-empty "${key}" token`);
    tokens[key] = value.trim();
  }
  return tokens;
}

export function validateBuild() {
  const required = [
    "electron/dist/main.cjs",
    "frontend/dist/index.html",
    "sidecar/target/debug/exoshelf",
  ];
  const missing = required.filter((relative) => !fs.existsSync(path.join(repoRoot, relative)));
  if (missing.length > 0)
    throw new Error(`build artifacts missing (${missing.join(", ")}); run: just build-debug`);
}

export { graphql, apiStats } from "./live-uat-graphql.mjs";
import { graphql } from "./live-uat-graphql.mjs";

const pickMe = (data) => (Array.isArray(data?.me) ? data.me[0] : data?.me);

export async function fetchMe(token) {
  const me = pickMe(await graphql(token, "query { me { id username } }"));
  if (!me || typeof me.id !== "number") throw new Error("me query returned no Hardcover account");
  return { id: me.id, username: me.username ?? String(me.id) };
}

export async function listUserBooks(token) {
  const me = pickMe(await graphql(token, "query { me { user_books { id book_id } } }"));
  return Array.isArray(me?.user_books) ? me.user_books : [];
}

export async function wipeLibrary(token) {
  const rows = await listUserBooks(token);
  for (const row of rows) {
    await graphql(
      token,
      "mutation DeleteUserBook($id: Int!) { delete_user_book(id: $id) { id } }",
      {
        id: row.id,
      },
    );
  }
  const remaining = await listUserBooks(token);
  if (remaining.length > 0) throw new Error(`library wipe left ${remaining.length} book(s)`);
  return rows.length;
}

async function findPrintBook(token, query) {
  const search = await graphql(
    token,
    'query Search($q: String!) { search(query: $q, query_type: "Book", per_page: 10, page: 1) { ids } }',
    { q: query },
  );
  const ids = (search.search?.ids ?? [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  if (ids.length === 0) return null;
  const data = await graphql(
    token,
    "query Books($ids: [Int!]!) { books(where: { id: { _in: $ids } }, limit: 10) { id title editions { id pages audio_seconds reading_format_id edition_format } } }",
    { ids },
  );
  for (const book of data.books ?? []) {
    for (const edition of book.editions ?? []) {
      const format = String(edition.edition_format ?? "").toLowerCase();
      const audio =
        format === "audiobook" ||
        edition.reading_format_id === 2 ||
        (typeof edition.audio_seconds === "number" && edition.audio_seconds > 0);
      if (!audio && Number.isInteger(edition.pages) && edition.pages > 0) {
        return { bookId: book.id, title: book.title, editionId: edition.id, pages: edition.pages };
      }
    }
  }
  return null;
}

export async function pickLiveBooks(token) {
  const picked = [];
  for (const query of BOOK_SEARCHES) {
    if (picked.length >= 2) break;
    const book = await findPrintBook(token, query);
    if (book && !picked.some((candidate) => candidate.bookId === book.bookId)) picked.push(book);
  }
  if (picked.length < 2)
    throw new Error("could not find two real Hardcover books with print editions");
  return { finished: picked[0], reading: picked[1] };
}

function tokenExpiryMs(token) {
  const parts = token.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (typeof payload.exp === "number" && payload.exp * 1000 > Date.now())
        return payload.exp * 1000;
    } catch {
      // not a JWT; fall through to a fixed lifetime
    }
  }
  return Date.now() + 6 * 60 * 60 * 1000;
}

export function credentialsJson(account, token) {
  return JSON.stringify({
    accessToken: token,
    refreshToken: "live-uat-no-refresh",
    expiresAt: tokenExpiryMs(token),
    username: account.username,
    accountId: account.id,
  });
}

export function makeProfile() {
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const scratch = path.join(os.tmpdir(), `exoshelf-live-uat-${runId}`);
  const profile = {
    runId,
    scratch,
    databasePath: path.join(scratch, "exoshelf.db"),
    tokenPath: path.join(scratch, "hardcover-tokens"),
    libraryDir: path.join(scratch, "library"),
    configDir: path.join(scratch, "config"),
    dataDir: path.join(scratch, "data"),
    cacheDir: path.join(scratch, "cache"),
    artifactsDir: path.join(repoRoot, "artifacts", "live-uat", runId),
  };
  for (const key of ["scratch", "libraryDir", "configDir", "dataDir", "cacheDir", "artifactsDir"]) {
    fs.mkdirSync(profile[key], { recursive: true, mode: 0o700 });
  }
  for (const name of ["minimal.epub", "minimal.pdf"]) {
    const dest = path.join(profile.libraryDir, name);
    fs.copyFileSync(path.join(repoRoot, "tests", "fixtures", "books", name), dest);
  }
  return profile;
}

function appEnv(profile) {
  const env = { ...process.env };
  delete env.EXOSHELF_HARDCOVER_BASE_URL;
  delete env.EXOSHELF_HARDCOVER_RECOVERY_RETRY_MS;
  Object.assign(env, {
    TEST_DATABASE_PATH: profile.databasePath,
    TEST_LIBRARY_PATH: profile.libraryDir,
    XDG_CONFIG_HOME: profile.configDir,
    XDG_DATA_HOME: profile.dataDir,
    XDG_CACHE_HOME: profile.cacheDir,
  });
  return env;
}

export async function waitUntil(
  check,
  { timeout = 30000, interval = 1000, label = "condition" } = {},
) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

export const listBooks = (page) => page.evaluate(() => window.exoshelf.invoke("list_books", {}));

export async function launchApp(profile, tokenBlob, state) {
  if (tokenBlob === null) fs.rmSync(profile.tokenPath, { force: true });
  else fs.writeFileSync(profile.tokenPath, tokenBlob, { mode: 0o600 });
  const app = await electron.launch({
    args: [
      path.join(repoRoot, "electron", "dist", "main.cjs"),
      "--no-sandbox",
      "--ozone-platform=x11",
    ],
    env: appEnv(profile),
    timeout: 60000,
  });
  state.app = app;
  fs.mkdirSync(profile.artifactsDir, { recursive: true });
  const mainLog = path.join(profile.artifactsDir, "electron-main.log");
  const appendLog = (chunk) => {
    try {
      fs.appendFileSync(mainLog, chunk);
    } catch {
      // Artifact logging must never crash the runner.
    }
  };
  app.process().stdout?.on("data", appendLog);
  app.process().stderr?.on("data", appendLog);
  const page = await app.firstWindow({ timeout: 60000 });
  state.page = page;
  await page.getByTestId("app-shell").waitFor({ state: "visible", timeout: 60000 });
  await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 60000 });
  await waitUntil(
    async () => {
      const books = await listBooks(page);
      return Object.values(SEEDED_BOOKS).every((title) =>
        books.some((book) => book.title === title),
      );
    },
    { timeout: 60000, label: "seeded library import" },
  );
  return page;
}

export async function closeApp(state) {
  const app = state.app;
  state.app = null;
  state.page = null;
  if (app) await app.close().catch(() => {});
}

export async function screenshot(page, profile, name) {
  await page.screenshot({ path: path.join(profile.artifactsDir, name) }).catch(() => {});
}

export async function encryptWithSafeStorage(app, plain) {
  let bytes;
  try {
    bytes = await app.evaluate(async ({ safeStorage }, text) => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        throw new Error("Electron safeStorage encryption is not available on this host");
      }
      const encrypted = await safeStorage.encryptStringAsync(text);
      const view = encrypted instanceof Uint8Array ? encrypted : new Uint8Array(encrypted);
      return Array.from(view);
    }, plain);
  } catch (error) {
    throw new Error(`could not encrypt credentials via Electron safeStorage: ${error.message}`);
  }
  return Buffer.from(bytes);
}

function withDb(databasePath, fn) {
  const db = new DatabaseSync(databasePath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export const syncMetaValue = (databasePath, key) =>
  withDb(
    databasePath,
    (db) => db.prepare("SELECT value FROM sync_meta WHERE key = ?").get(key)?.value ?? null,
  );

const CONSENT_SQL =
  "SELECT key, value FROM sync_meta WHERE key GLOB 'hardcover_recovery_*' ORDER BY key";
export const recoveryConsentKeys = (databasePath) =>
  withDb(databasePath, (db) => db.prepare(CONSENT_SQL).all());

export function seedEvidence(databasePath, booksByTitle, picked) {
  const entry = (title, book, percent, db) => {
    const uid = booksByTitle.get(title);
    if (!uid) throw new Error(`seeded book not found: ${title}`);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO book_provider_links (book_uid, provider, remote_id, status, status_updated_at) VALUES (?, 'hardcover', ?, NULL, NULL) ON CONFLICT(book_uid, provider) DO UPDATE SET remote_id = excluded.remote_id, status = NULL, status_updated_at = NULL",
    ).run(uid, String(book.bookId));
    db.prepare(
      "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, updated_at) VALUES (?, 'hardcover', ?, ?, ?) ON CONFLICT(book_uid, provider) DO UPDATE SET edition_id = excluded.edition_id, facts = excluded.facts, updated_at = excluded.updated_at",
    ).run(
      uid,
      book.editionId,
      JSON.stringify({
        hardcoverBookId: book.bookId,
        edition: { id: book.editionId, pages: book.pages },
      }),
      now,
    );
    db.prepare(
      "INSERT INTO reading_progress (book_uid, progress_percent, updated_at) VALUES (?, ?, ?) ON CONFLICT(book_uid) DO UPDATE SET progress_percent = excluded.progress_percent, updated_at = excluded.updated_at",
    ).run(uid, percent, now);
  };
  withDb(databasePath, (db) => {
    entry(SEEDED_BOOKS.finished, picked.finished, 100, db);
    entry(SEEDED_BOOKS.reading, picked.reading, 50, db);
  });
}

export function seedSyncChoice(databasePath, accountId) {
  const now = new Date().toISOString();
  withDb(databasePath, (db) => {
    const write = db.prepare(
      "INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    write.run("hardcover_sync_choice", "future_only");
    write.run("hardcover_sync_choice_account", String(accountId));
    write.run("hardcover_sync_choice_at", now);
  });
}

export function localSnapshot(databasePath, { withoutRecovery = false } = {}) {
  const snapshot = withDb(databasePath, (db) =>
    Object.fromEntries(
      Object.entries(TABLES).map(([table, sql]) => [table, db.prepare(sql).all()]),
    ),
  );
  if (withoutRecovery) {
    snapshot.sync_meta = snapshot.sync_meta.filter(
      (row) => !String(row.key).startsWith("hardcover_recovery_"),
    );
  }
  return JSON.stringify(snapshot);
}

export async function remoteUserBooks(token, bookIds) {
  const data = await graphql(
    token,
    "query Verify($ids: [Int!]!) { me { user_books(where: { book_id: { _in: $ids } }) { id book_id edition_id user_book_status { status slug } user_book_reads { id progress progress_pages started_at finished_at } } } }",
    { ids: bookIds },
  );
  return pickMe(data)?.user_books ?? [];
}

export async function openHardcoverSettings(page) {
  if ((await page.getByTestId("settings-view").count()) === 0) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  }
  await page.getByTestId("settings-view").waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: "Connected accounts" }).click();
  await page.getByRole("tab", { name: "Hardcover" }).click();
  await page.getByTestId("hardcover-settings").waitFor({ state: "visible", timeout: 30000 });
}

export async function enableHardcover(page) {
  const toggle = page.getByTestId("hardcover-enabled");
  await toggle.waitFor({ state: "visible", timeout: 30000 });
  const enabled = async () => (await toggle.getAttribute("aria-checked")) === "true";
  if (!(await enabled())) await toggle.click();
  await waitUntil(enabled, { label: "Hardcover enabled" });
}

export async function signedInAs(page, username) {
  await waitUntil(
    async () =>
      (
        (await page
          .getByTestId("hardcover-username")
          .textContent()
          .catch(() => "")) ?? ""
      ).trim() === username,
    { timeout: 45000, label: `Hardcover signed in as ${username}` },
  );
}

export async function revealControl(page, testId) {
  const control = page.getByTestId(testId);
  if (await control.isVisible().catch(() => false)) return;
  await page.getByText("Advanced", { exact: true }).click();
  await control.waitFor({ state: "visible", timeout: 15000 });
}

export const statusMatches = (row, label, slug) => {
  const lower = (v) =>
    String(v ?? "")
      .trim()
      .toLowerCase();
  return (
    lower(row?.user_book_status?.slug) === slug || lower(row?.user_book_status?.status) === label
  );
};
