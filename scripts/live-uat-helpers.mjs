/** Shared drivers for the opt-in real-account Hardcover live scenarios. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  graphql,
  listBooks,
  repoRoot,
  sleep,
  syncMetaValue,
  waitUntil,
} from "./hardcover-live-uat-support.mjs";

export { graphql, sleep, waitUntil };

const DEDUPE =
  "canonical_id: { _is_null: true }, is_partial_book: { _eq: false }, book_status_id: { _eq: 1 }";
const CATALOG_FIELDS = `id title slug contributions { contribution author { name } }
  editions(order_by: { users_read_count: desc }) { id edition_format reading_format_id audio_seconds pages isbn_10 isbn_13 }`;

const TERMS = [
  "Moby Dick",
  "Pride and Prejudice",
  "The Great Gatsby",
  "Frankenstein",
  "Heretics of Dune",
  "Jane Eyre",
  "The Hobbit",
  "Brave New World",
  "The Odyssey",
  "To Kill a Mockingbird",
];

export function pickMe(data) {
  return Array.isArray(data?.me) ? data.me[0] : data?.me;
}

export async function pickCatalogSet(token, count) {
  const chosen = [];
  const usedIds = new Set();
  for (const term of TERMS) {
    if (chosen.length >= count) break;
    const search = await graphql(
      token,
      'query SearchIds($q: String!, $limit: Int!, $page: Int!) { search(query: $q, query_type: "Book", per_page: $limit, page: $page) { ids } }',
      { q: term, limit: 10, page: 1 },
    );
    const ids = (search.search?.ids ?? [])
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) continue;
    const data = await graphql(
      token,
      `query BooksByIds($ids: [Int]!) { books(where: { id: { _in: $ids }, ${DEDUPE} }) { ${CATALOG_FIELDS} } }`,
      { ids },
    );
    const books = (data.books ?? []).sort(
      (left, right) => ids.indexOf(left.id) - ids.indexOf(right.id),
    );
    for (const book of books) {
      if (chosen.length >= count) break;
      if (usedIds.has(book.id)) continue;
      for (const edition of book.editions ?? []) {
        if (chosen.length >= count || usedIds.has(book.id)) break;
        const audio =
          edition.reading_format_id === 2 ||
          String(edition.edition_format ?? "").toLowerCase() === "audiobook" ||
          (edition.audio_seconds ?? 0) > 0;
        const isbn13 = String(edition.isbn_13 ?? "").replace(/[^0-9]/g, "");
        if (audio || !(edition.pages > 0) || isbn13.length !== 13) continue;
        const check = await graphql(
          token,
          `query BooksByIsbn($isbn: String!) { books(where: { editions: { _or: [{ isbn_10: { _eq: $isbn } }, { isbn_13: { _eq: $isbn } }] }, ${DEDUPE} }) { ${CATALOG_FIELDS} } }`,
          { isbn: isbn13 },
        );
        if (check.books?.length !== 1 || check.books[0].id !== book.id) continue;
        const bySlug = await graphql(
          token,
          `query BooksBySlug($slug: String!) { books(where: { slug: { _eq: $slug }, ${DEDUPE} }, limit: 1) { ${CATALOG_FIELDS} } }`,
          { slug: book.slug },
        );
        if (bySlug.books?.length !== 1) continue;
        usedIds.add(book.id);
        chosen.push({
          query: term,
          bookId: book.id,
          title: book.title,
          slug: book.slug,
          author: book.contributions?.[0]?.author?.name ?? "",
          editionId: edition.id,
          pages: edition.pages,
          isbn13,
        });
      }
    }
  }
  if (chosen.length < count) {
    throw new Error(`picked only ${chosen.length} distinct catalog books; needed ${count}`);
  }
  return chosen;
}

export async function remoteBooksFor(token, bookIds) {
  if (bookIds.length === 0) return [];
  const data = await graphql(
    token,
    `
      query RemoteCheck($ids: [Int!]!) {
        me {
          user_books(where: { book_id: { _in: $ids } }) {
            id
            book_id
            edition_id
            rating
            user_book_status {
              status
              slug
            }
            user_book_reads(order_by: { id: asc }) {
              id
              progress
              progress_pages
              started_at
              finished_at
              edition_id
            }
          }
        }
      }
    `,
    { ids: bookIds },
  );
  return pickMe(data)?.user_books ?? [];
}

export async function remoteForBook(token, bookId) {
  return (await remoteBooksFor(token, [bookId]))[0] ?? null;
}

export const remoteStatus = (row) =>
  row?.user_book_status?.status ?? row?.user_book_status?.slug ?? null;

export function seedDerivedEpubs(profile, defs) {
  const source = path.join(repoRoot, "tests", "fixtures", "books", "minimal.epub");
  const payloadPath = path.join(profile.scratch, "epub-defs.json");
  const pyPath = path.join(profile.scratch, "make-epubs.py");
  fs.writeFileSync(payloadPath, JSON.stringify(defs));
  fs.writeFileSync(
    pyPath,
    `import json, re, zipfile, uuid, sys
from xml.sax.saxutils import escape
defs = json.load(open(sys.argv[1]))
src, out = sys.argv[2], sys.argv[3]
with zipfile.ZipFile(src) as z:
    names = z.namelist()
    raw = {n: z.read(n) for n in names}
for d in defs:
    opf = raw['OEBPS/content.opf'].decode('utf-8')
    opf = re.sub(r'<dc:title>.*?</dc:title>', '<dc:title>' + escape(d['localTitle']) + '</dc:title>', opf)
    opf = re.sub(r'<dc:creator>.*?</dc:creator>', '<dc:creator>' + escape(d.get('author') or 'UAT Author') + '</dc:creator>', opf)
    opf = re.sub(r'<dc:identifier id="pub-id">.*?</dc:identifier>', '<dc:identifier id="pub-id">urn:uuid:' + str(uuid.uuid4()) + '</dc:identifier>', opf)
    if d.get('isbn13'):
        isbn = d['isbn13']
        pretty = isbn
        if re.search(r'<dc:identifier opf:scheme="ISBN">.*?</dc:identifier>', opf):
            opf = re.sub(r'<dc:identifier opf:scheme="ISBN">.*?</dc:identifier>', '<dc:identifier opf:scheme="ISBN">' + pretty + '</dc:identifier>', opf)
        else:
            opf = opf.replace('</metadata>', '<dc:identifier opf:scheme="ISBN">' + pretty + '</dc:identifier></metadata>')
    else:
        opf = re.sub(r'\\s*<dc:identifier opf:scheme="ISBN">.*?</dc:identifier>', '', opf)
    target = out + '/' + d['file']
    with zipfile.ZipFile(target, 'w') as zout:
        for n in names:
            zout.writestr(n, opf.encode('utf-8') if n == 'OEBPS/content.opf' else raw[n])
`,
  );
  execFileSync("python3", [pyPath, payloadPath, source, profile.libraryDir]);
}

export function pendingProgress(databasePath) {
  const db = new DatabaseSync(databasePath);
  try {
    return db.prepare("SELECT * FROM book_provider_pending_progress ORDER BY book_uid").all();
  } finally {
    db.close();
  }
}

export function providerLink(databasePath, bookUid) {
  const db = new DatabaseSync(databasePath);
  try {
    return db.prepare("SELECT * FROM book_provider_links WHERE book_uid = ?").get(bookUid) ?? null;
  } finally {
    db.close();
  }
}

export const listLocalBooks = (page) => listBooks(page);

export async function bookByTitle(page, title) {
  const books = await listBooks(page);
  const found = books.find((book) => book.title === title);
  if (!found) throw new Error(`local book "${title}" not found in ${books.length} books`);
  return found;
}

export const getMatchState = (page, bookUid) =>
  page.evaluate(
    (uid) =>
      window.exoshelf.invoke("get_provider_match_state", { bookUid: uid, provider: "hardcover" }),
    bookUid,
  );

export function expectedLastPage(matchState) {
  const facts = matchState?.match?.facts;
  const editionId = matchState?.match?.editionId ?? facts?.edition?.id ?? null;
  const fromList = facts?.editions?.find((edition) => edition.id === editionId)?.pages ?? null;
  return fromList ?? facts?.edition?.pages ?? null;
}

export async function closeSettings(page) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const win = page.getByTestId("settings-window");
    if ((await win.count()) === 0) return;
    const button = page.getByRole("button", { name: "Close settings" });
    if ((await button.count()) > 0)
      await button
        .first()
        .click({ timeout: 3000 })
        .catch(() => {});
    else await page.keyboard.press("Escape");
    await win.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  }
  if ((await page.getByTestId("settings-window").count()) > 0) {
    throw new Error("settings window did not close");
  }
}

export async function ensureLibrary(page) {
  if ((await page.getByTestId("hardcover-rebuild-dialog").count()) > 0) {
    await page
      .getByTestId("hardcover-rebuild-close")
      .click()
      .catch(() => {});
  }
  if ((await page.getByTestId("reader-view").count()) > 0)
    await page.getByTestId("reader-back").click();
  else if ((await page.getByTestId("book-detail").count()) > 0)
    await page.getByTestId("detail-back").click();
  await closeSettings(page);
  await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 30000 });
}

export async function showAllBooks(page) {
  await ensureLibrary(page);
  await page.getByRole("button", { name: "All Books", exact: true }).click();
  await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 30000 });
}

export async function openBook(page, title, { hardcover = true } = {}) {
  await showAllBooks(page);
  const card = page.locator(`[aria-label="${title} (EPUB)"]`).first();
  await card.waitFor({ state: "visible", timeout: 30000 });
  await card.dblclick();
  await page.getByTestId("book-detail").waitFor({ state: "visible", timeout: 30000 });
  await page.getByTestId("detail-tab-overview").click();
  if (hardcover) {
    await page
      .locator('[data-testid="hardcover-section"], [data-testid="hardcover-match-panel"]')
      .first()
      .waitFor({ state: "visible", timeout: 30000 });
  } else await sleep(1500);
}

export async function ensureMatchForms(page, title) {
  await sleep(4000);
  await openBook(page, title);
  await page.getByTestId("hardcover-match-panel").waitFor({ state: "visible", timeout: 30000 });
  let lastRetryAt = 0;
  let lastInsteadAt = 0;
  await waitUntil(
    async () => {
      if (
        await page
          .getByTestId("hardcover-paste-url")
          .isVisible()
          .catch(() => false)
      )
        return true;
      const now = Date.now();
      const errorBox = page.getByTestId("hardcover-match-error");
      if (await errorBox.isVisible().catch(() => false)) {
        if (now - lastRetryAt > 12000) {
          lastRetryAt = now;
          await page
            .getByTestId("hardcover-match-retry")
            .click()
            .catch(() => {});
        }
        return false;
      }
      const instead = page.getByTestId("hardcover-search-instead");
      if ((await instead.isVisible().catch(() => false)) && now - lastInsteadAt > 3000) {
        lastInsteadAt = now;
        await instead.click().catch(() => {});
      }
      return false;
    },
    { timeout: 120000, interval: 1500, label: "manual search and paste forms visible" },
  );
}

export async function openViaPasteLink(page, title, slug) {
  await ensureMatchForms(page, title);
  await page.getByTestId("hardcover-paste-url").fill(`https://hardcover.app/books/${slug}`);
  await page.getByTestId("hardcover-paste-submit").click();
  await page.getByTestId("hardcover-section-title").waitFor({ state: "visible", timeout: 30000 });
}

export async function saveLocalProgress(page, bookId, percent) {
  await page.evaluate(
    ({ id, value }) =>
      window.exoshelf.invoke("save_reading_progress", {
        bookId: id,
        progress: { progressPercent: value },
      }),
    { id: bookId, value: percent },
  );
}

export async function openAndCloseReader(page, title) {
  await openBook(page, title, { hardcover: false });
  await page.getByTestId("detail-continue").click();
  const host = page.locator("div[data-epub-host]");
  await host.waitFor({ state: "attached", timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.querySelector("div[data-epub-host]")?.getAttribute("data-epub-state") === "ready",
    undefined,
    { timeout: 30000 },
  );
  await page.getByTestId("reader-back").click();
  await page.getByTestId("library-view").waitFor({ state: "visible", timeout: 30000 });
}

export async function setLocalLinkCheck(page, bookUid) {
  const state = await getMatchState(page, bookUid);
  return state?.match != null;
}

export function cachedUserBook(databasePath, bookUid) {
  const db = new DatabaseSync(databasePath);
  try {
    const row = db
      .prepare(
        "SELECT user_book FROM provider_user_book_cache WHERE book_uid = ? ORDER BY updated_at DESC LIMIT 1",
      )
      .get(bookUid);
    return row?.user_book ? JSON.parse(row.user_book) : null;
  } finally {
    db.close();
  }
}

export const waitCache = (databasePath, bookUid, predicate, label, timeout = 60000) =>
  waitUntil(
    () => {
      const entry = cachedUserBook(databasePath, bookUid);
      return entry !== null && predicate(entry) ? entry : null;
    },
    { interval: 500, label, timeout },
  );

export const waitDrained = (databasePath, bookUid, label, timeout = 90000) =>
  waitUntil(() => !pendingProgress(databasePath).some((row) => row.book_uid === bookUid) || null, {
    interval: 500,
    label,
    timeout,
  });

export const remoteVerified = (token, bookId, predicate, label, timeout = 45000) =>
  waitUntil(
    async () => {
      const row = await remoteForBook(token, bookId);
      return row !== null && predicate(row) ? row : null;
    },
    { interval: 2500, timeout, label },
  );

export const expectedReadingPage = (percent, pages) =>
  Math.min(Math.max(1, Math.round((percent / 100) * pages)), Math.max(1, pages - 1));

export async function pushPercentQuiet(ctx, book, percent, label) {
  await saveLocalProgress(ctx.state.page, book.id, percent);
  await waitDrained(
    ctx.profile.databasePath,
    book.bookUid,
    `${label || percent + "%"} quiet flush`,
    135000,
  );
}

/** Sets the Radix Hardcover switch to `desired` and waits until DOM and DB agree. */
export async function setHardcoverSwitch(page, databasePath, desired) {
  const toggle = page.getByTestId("hardcover-enabled");
  await toggle.waitFor({ state: "visible", timeout: 30000 });
  const expectedAria = desired ? "true" : "false";
  const expectedMeta = desired ? "1" : "0";
  await waitUntil(
    async () => {
      if ((await toggle.getAttribute("aria-checked")) !== expectedAria) {
        await toggle.click({ timeout: 3000 }).catch(() => {});
        await sleep(500);
      }
      return (
        (await toggle.getAttribute("aria-checked")) === expectedAria &&
        syncMetaValue(databasePath, "hardcover_enabled") === expectedMeta
      );
    },
    { interval: 1000, timeout: 30000, label: `Hardcover switch ${desired}` },
  );
}
