import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "../fixtures/electron-app.js";
import { libraryDir } from "../setup/environment.js";
import { seededBookTitles } from "../setup/fixtures.js";
import {
  closeHardcoverSettings,
  enableHardcover,
  installFakeHardcoverBrowser,
  openHardcoverSettings,
  prepareHardcoverTest,
  signInHardcover,
} from "../setup/hardcover.js";
import { ensureLibrary, openBookDetail, waitForLibraryView } from "./helpers.js";
import {
  coreHardcoverScenario,
  duneFixture,
  matchedLibraryScenario,
  minimalBookFixture,
  minimalManualFixture,
} from "../../tests/support/hardcover/fixtureScenarios.js";

interface LibraryBook {
  id: number;
  title: string;
  bookUid: string;
  isbn: string | null;
  author: string | null;
}

const minimalBookCard = `${seededBookTitles.epub} (EPUB)`;
const minimalManualCard = `${seededBookTitles.pdf} (PDF)`;
const largePdfCard = `${seededBookTitles.largePdf} (PDF)`;
const mixedPdfCard = `${seededBookTitles.mixedPdf} (PDF)`;

async function libraryBooks(page: Page): Promise<LibraryBook[]> {
  return (await page.evaluate(() => window.exoshelf!.invoke("list_books", {}))) as LibraryBook[];
}

async function bookIdByTitle(page: Page, title: string): Promise<number> {
  const books = await libraryBooks(page);
  const book = books.find((candidate) => candidate.title === title);
  if (!book) throw new Error(`book not found: ${title}`);
  return book.id;
}

function minimalBookWithTitle(title: string) {
  return {
    ...coreHardcoverScenario,
    books: (coreHardcoverScenario.books ?? []).map((book) =>
      book.id === minimalBookFixture.id ? { ...book, title } : book,
    ),
  };
}

test.describe("Hardcover integration", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, coreHardcoverScenario);
    if (hardcoverServer !== null) hardcoverServer.setExpiresIn(3600);
  });

  test("signs in through the loopback flow and signs out without network traffic", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await openHardcoverSettings(page);
    await expect(page.getByTestId("hardcover-enabled")).not.toBeChecked();
    await expect(page.getByTestId("hardcover-sign-in")).toHaveCount(0);

    await enableHardcover(page);
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
    await page.getByTestId("hardcover-sign-in").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader", { timeout: 30000 });

    await page.getByTestId("hardcover-sign-out").click();
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
    const requestsAfterSignOut = server.requests.length;
    await page.waitForTimeout(200);
    expect(server.requests.length).toBe(requestsAfterSignOut);

    await page.getByTestId("hardcover-enabled").click();
    await expect(page.getByTestId("hardcover-enabled")).not.toBeChecked();
    await expect(page.getByTestId("hardcover-sign-in")).toHaveCount(0);
    await page.getByTestId("hardcover-enabled").click();
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
  });

  test("turning the switch off hides Hardcover and stops all requests", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await ensureLibrary(page);

    await openHardcoverSettings(page);
    await page.getByTestId("hardcover-enabled").click();
    await expect(page.getByTestId("hardcover-enabled")).not.toBeChecked();
    await closeHardcoverSettings(page);
    const requestsBefore = server.requests.length;

    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-surface")).toHaveCount(0);
    await page.waitForTimeout(250);
    expect(server.requests.length).toBe(requestsBefore);
    await ensureLibrary(page);

    await openHardcoverSettings(page);
    await page.getByTestId("hardcover-enabled").click();
    await expect(page.getByTestId("hardcover-username")).toHaveText("Reader");
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
  });

  test("auto-matches by ISBN and shows the cached facts and editions", async ({ page }) => {
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);

    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-section-title")).toHaveText("A Minimal Book");
    await expect(page.getByTestId("hardcover-section-author")).toContainText("Ada Lovelace · 1843");
    await expect(page.getByTestId("hardcover-section-genres")).toContainText("Classic");
    await expect(
      page.getByTestId("hardcover-section-edition-select").locator("option"),
    ).toHaveCount(2);
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("");
    const book = (await libraryBooks(page)).find(
      (candidate) => candidate.title === seededBookTitles.epub,
    );
    const matchState = (await page.evaluate(
      (bookUid) =>
        window.exoshelf!.invoke("get_provider_match_state", { bookUid, provider: "hardcover" }),
      book!.bookUid,
    )) as { match: { coverPath: string | null } };
    expect(matchState.match.coverPath).toBeTruthy();
  });

  test("suggests and accepts a search result", async ({ page }) => {
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalManualCard);

    const candidate = page.getByTestId(`hardcover-candidate-${minimalManualFixture.id}`);
    await expect(candidate).toBeVisible({ timeout: 30000 });
    await candidate.getByTestId(`hardcover-accept-${minimalManualFixture.id}`).click();
    await expect(page.getByTestId("hardcover-section-title")).toHaveText("A Minimal Manual");
  });

  test("searches manually and accepts a result", async ({ page }) => {
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, largePdfCard);
    await expect(page.getByTestId("hardcover-not-found")).toBeVisible({ timeout: 30000 });

    await page.getByTestId("hardcover-search-title").fill("Dune");
    await page.getByTestId("hardcover-search-author").fill("Frank Herbert");
    await page.getByTestId("hardcover-search-submit").click();
    const candidate = page.getByTestId(`hardcover-candidate-${duneFixture.id}`);
    await expect(candidate).toBeVisible({ timeout: 30000 });
    await candidate.getByTestId(`hardcover-accept-${duneFixture.id}`).click();
    await expect(page.getByTestId("hardcover-section-title")).toHaveText("Dune");
  });

  test("resolves a pasted link", async ({ page }) => {
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, mixedPdfCard);
    await expect(page.getByTestId("hardcover-not-found")).toBeVisible({ timeout: 30000 });

    await page.getByTestId("hardcover-paste-url").fill("https://example.com/not-a-book");
    await page.getByTestId("hardcover-paste-submit").click();
    await expect(page.getByTestId("hardcover-paste-error")).toContainText(
      "doesn't look like a Hardcover link",
    );
    await page.getByTestId("hardcover-paste-url").fill("https://hardcover.app/books/dune");
    await page.getByTestId("hardcover-paste-submit").click();
    await expect(page.getByTestId("hardcover-section-title")).toHaveText("Dune");
  });

  test("queues a reader page turn and flushes it on reader close", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await page.getByTestId("detail-continue").click();

    const host = page.locator("div[data-epub-host]");
    await host.waitFor({ state: "attached", timeout: 30000 });
    await expect(host).toHaveAttribute("data-epub-state", "ready", { timeout: 30000 });
    await page.keyboard.press("Home");
    await expect
      .poll(
        async () => ({
          section: await host.getAttribute("data-epub-section"),
          fraction: await host.getAttribute("data-epub-fraction"),
        }),
        { timeout: 30000 },
      )
      .toEqual({ section: "0", fraction: "0" });

    await page.keyboard.press("ArrowRight");
    await expect
      .poll(
        async () => {
          const section = await host.getAttribute("data-epub-section");
          const fraction = Number((await host.getAttribute("data-epub-fraction")) ?? "0");
          return section !== "0" || fraction > 0;
        },
        { timeout: 30000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => {
          const progress = await page.evaluate(
            (id) => window.exoshelf!.invoke("get_reading_progress", { bookId: id }),
            bookId,
          );
          return progress === null ? null : "saved";
        },
        { timeout: 10000 },
      )
      .toBe("saved");
    expect(server.state.userBookFor(minimalBookFixture.id)).toBeNull();

    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("library-view")).toBeVisible({ timeout: 30000 });
    await expect
      .poll(() => server.state.userBookFor(minimalBookFixture.id)?.statusId, { timeout: 30000 })
      .toBe(2);
    await expect
      .poll(() => server.state.userBookFor(minimalBookFixture.id)?.reads[0]?.progressPages ?? 0, {
        timeout: 30000,
      })
      .toBeGreaterThan(0);
  });

  test("reads the seeded entry, updates rating and status, and jumps to the remote position", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(matchedLibraryScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await openBookDetail(page, minimalBookCard);

    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading");
    await expect(page.getByTestId("hardcover-rating-value")).toHaveText("4 out of 5");
    await expect(page.getByTestId("hardcover-section-position")).toHaveText("Page 30 of 120");
    await expect(page.getByTestId("hardcover-go-there")).toBeVisible();
    await page.getByTestId("hardcover-go-there").click();
    await expect(page.getByTestId("hardcover-go-there")).toHaveCount(0);
    const progress = (await page.evaluate(
      (id) => window.exoshelf!.invoke("get_reading_progress", { bookId: id }),
      bookId,
    )) as { progressPercent: number | null } | null;
    expect(progress?.progressPercent).toBe(25);

    await page.getByTestId("hardcover-rating-4.5").click();
    await expect(page.getByTestId("hardcover-rating-value")).toHaveText("4.5 out of 5");
    await expect.poll(() => server.state.userBookFor(minimalBookFixture.id)?.rating).toBe(4.5);

    await page.getByTestId("hardcover-section-status-select").selectOption("paused");
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("paused");
    await expect.poll(() => server.state.userBookFor(minimalBookFixture.id)?.statusId).toBe(4);
  });

  test("shows a removal from the Hardcover shelf and re-shelves the book", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(matchedLibraryScenario);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("reading");
    await ensureLibrary(page);

    server.state.removeUserBooks(minimalBookFixture.id);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-status-note")).toContainText(
      "Removed from your Hardcover library",
      { timeout: 30000 },
    );
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("");
    await page.getByTestId("hardcover-section-status-select").selectOption("want_to_read");
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("want_to_read");
    await expect(page.getByTestId("hardcover-section-status-note")).toHaveCount(0);
    await expect.poll(() => server.state.userBookFor(minimalBookFixture.id)?.statusId).toBe(1);
  });

  test("pushing Read from the status control finishes locally and writes the remote read", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    const bookId = await bookIdByTitle(page, seededBookTitles.epub);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });

    await page.getByTestId("hardcover-section-status-select").selectOption("read");
    await expect(page.getByTestId("hardcover-section-status-select")).toHaveValue("read");
    const entry = () => server.state.userBookFor(minimalBookFixture.id);
    await expect.poll(() => entry()?.statusId, { timeout: 30000 }).toBe(3);
    await expect.poll(() => entry()?.reads.length, { timeout: 30000 }).toBe(1);
    await expect.poll(() => entry()?.reads[0]?.progressPages, { timeout: 30000 }).toBe(120);
    expect(entry()?.reads[0]?.finishedAt).not.toBeNull();
    const progress = (await page.evaluate(
      (id) => window.exoshelf!.invoke("get_reading_progress", { bookId: id }),
      bookId,
    )) as { progressPercent: number | null } | null;
    expect(progress?.progressPercent).toBe(100);
  });

  test("copies picked metadata from Hardcover without modifying the book file", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.reset(minimalBookWithTitle("The Analytical Engine"));
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    const epubPath = path.join(libraryDir, "minimal.epub");
    const bytesBefore = readFileSync(epubPath);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section-title")).toHaveText("The Analytical Engine", {
      timeout: 30000,
    });

    await page.getByTestId("detail-tab-metadata").click();
    await expect(page.getByTestId("metadata-panel")).toBeVisible({ timeout: 30000 });
    await page.getByTestId("metadata-panel-hardcover").click();
    await expect(page.getByTestId("hardcover-compare-dialog")).toBeVisible();
    await expect(page.getByTestId("hardcover-compare-remote-title")).toHaveText(
      "The Analytical Engine",
    );
    await expect(page.getByTestId("hardcover-compare-remote-publisher")).toHaveText(
      "Hardcover Press",
    );
    await page.getByTestId("hardcover-compare-check-title").click();
    await page.getByTestId("hardcover-compare-check-publisher").click();
    await page.getByTestId("hardcover-compare-check-subjects").click();
    await page.getByTestId("hardcover-compare-cover-check").click();
    await page.getByTestId("hardcover-compare-apply").click();
    await expect(page.getByTestId("hardcover-compare-dialog")).toHaveCount(0);

    await expect(page.getByTestId("metadata-title")).toHaveValue("The Analytical Engine");
    await expect(page.getByTestId("metadata-publisher")).toHaveValue("Hardcover Press");
    await expect(page.getByTestId("metadata-subjects-list")).toContainText("Classic");
    await expect(page.getByTestId("metadata-cover-restore")).toBeVisible();
    expect(readFileSync(epubPath).equals(bytesBefore)).toBe(true);
  });

  test("refreshes an expiring token and drops a revoked sign-in", async ({
    page,
    hardcoverServer,
  }) => {
    const server = hardcoverServer!;
    server.setExpiresIn(1);
    await signInHardcover(page);
    await closeHardcoverSettings(page);
    await page.waitForTimeout(1100);
    await openBookDetail(page, minimalBookCard);
    await expect(page.getByTestId("hardcover-section")).toBeVisible({ timeout: 30000 });
    const grants = server
      .requestsFor("/oauth2/token")
      .map((request) => new URLSearchParams(request.body).get("grant_type"));
    expect(grants).toContain("refresh_token");

    server.revoke();
    // Reopen the book: its display read hits the revoked token and the failed
    // refresh drops the sign-in. The identity probe is throttled to once a
    // minute, so the read is what detects the revocation deterministically.
    await ensureLibrary(page);
    await openBookDetail(page, minimalBookCard);
    await expect
      .poll(() => server.requestsFor("/oauth2/token").length, { timeout: 30000 })
      .toBeGreaterThan(grants.length);
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
    await waitForLibraryView(page);
    await expect(page.getByTestId("hardcover-surface")).toHaveCount(0);
    await openHardcoverSettings(page);
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
    await expect(page.getByTestId("hardcover-error")).toContainText(/sign in again/i);
  });
});
