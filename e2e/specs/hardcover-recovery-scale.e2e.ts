import { expect, test } from "../fixtures/electron-app.js";
import {
  installFakeHardcoverBrowser,
  prepareHardcoverTest,
  signInHardcover,
} from "../setup/hardcover.js";
import { clearLocalEvidence, scratchDatabase } from "../setup/hardcoverRebuild.js";
import { openComparison, STAMP } from "../setup/hardcoverRebuildApply.js";
import type { HardcoverFixtureScenario } from "../../tests/support/hardcover/fixtureState.js";

const SCALE_BOOKS = 1025;
const BATCH_SIZE = 25;
const BOOK_ID_BASE = 10_000;
const EDITION_ID_BASE = 20_000;
const SCALE_PREFIX = "scale-book-";

const scaleScenario: HardcoverFixtureScenario = {
  accounts: [{ id: 101, username: "Reader", userBooks: [] }],
  books: Array.from({ length: SCALE_BOOKS }, (_, index) => ({
    id: BOOK_ID_BASE + index,
    title: `Scale Book ${index}`,
    authors: ["Scale Author"],
    editions: [
      {
        id: EDITION_ID_BASE + index,
        format: "Hardcover",
        readingFormatId: 1,
        pages: 400,
        language: "en",
      },
    ],
  })),
};

function clearScaleEvidence(): void {
  const db = scratchDatabase();
  const prefix = `${SCALE_PREFIX}%`;
  for (const table of [
    "provider_user_book_cache",
    "book_provider_pending_progress",
    "provider_match_cache",
    "provider_match_miss",
    "book_provider_links",
    "reading_progress",
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE book_uid LIKE ?`).run(prefix);
  }
  db.prepare("DELETE FROM book_records WHERE uid LIKE ?").run(prefix);
  db.close();
}

function seedScaleEvidence(): void {
  const db = scratchDatabase();
  const book = db.prepare(
    "INSERT INTO book_records (uid, title, author, metadata_state) VALUES (?, ?, 'Scale Author', 'available')",
  );
  const link = db.prepare(
    "INSERT INTO book_provider_links (book_uid, provider, remote_id, status, status_updated_at) VALUES (?, 'hardcover', ?, NULL, ?)",
  );
  const match = db.prepare(
    "INSERT INTO provider_match_cache (book_uid, provider, edition_id, facts, updated_at) VALUES (?, 'hardcover', ?, ?, ?)",
  );
  const progress = db.prepare(
    "INSERT INTO reading_progress (book_uid, progress_percent, updated_at) VALUES (?, 50, ?)",
  );
  db.exec("BEGIN");
  try {
    for (let index = 0; index < SCALE_BOOKS; index += 1) {
      const uid = `${SCALE_PREFIX}${index}`;
      const remoteId = BOOK_ID_BASE + index;
      const editionId = EDITION_ID_BASE + index;
      book.run(uid, `Scale Book ${index}`);
      link.run(uid, String(remoteId), STAMP);
      match.run(
        uid,
        editionId,
        JSON.stringify({
          hardcoverBookId: remoteId,
          edition: { id: editionId, format: "Hardcover", pages: 400 },
          editions: [{ id: editionId, format: "Hardcover", pages: 400 }],
        }),
        STAMP,
      );
      progress.run(uid, STAMP);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

test.describe("Hardcover recovery scale (exoshelf-8sfi.6.4)", () => {
  test.beforeEach(async ({ electronApp, page, hardcoverServer }) => {
    await installFakeHardcoverBrowser(electronApp);
    await prepareHardcoverTest(page, hardcoverServer, scaleScenario);
    hardcoverServer!.setExpiresIn(3600);
    clearLocalEvidence();
    clearScaleEvidence();
    await signInHardcover(page, "Reader");
    seedScaleEvidence();
    hardcoverServer!.clearRequests();
  });

  test.afterEach(() => {
    clearScaleEvidence();
  });

  test("compares 1000+ matched books with bounded batched destination lookups", async ({
    page,
    hardcoverServer,
  }) => {
    test.setTimeout(120_000);
    const server = hardcoverServer!;

    await openComparison(page);
    await expect(page.getByTestId("hardcover-rebuild-destination")).toHaveText(
      "Hardcover account: Reader (#101)",
      { timeout: 30000 },
    );
    const totals = page.getByTestId("hardcover-rebuild-totals");
    await expect(totals).toContainText(`Suggested additions: ${SCALE_BOOKS}`, { timeout: 30000 });
    await expect(totals).toContainText("Things to check: 0");

    const requests = server.graphqlBodies("RebuildDestinations");
    expect(requests).toHaveLength(Math.ceil(SCALE_BOOKS / BATCH_SIZE));
    expect(server.graphqlBodies("RebuildDestination")).toHaveLength(0);
    const requested = new Set<number>();
    for (const request of requests) {
      const variables = request.variables ?? {};
      const aliases = request.query.match(/user_books\(where:/g)?.length ?? 0;
      expect(aliases).toBeGreaterThan(0);
      expect(aliases).toBeLessThanOrEqual(BATCH_SIZE);
      const ids = Object.values(variables).map(Number);
      expect(ids).toHaveLength(aliases);
      for (const id of ids) requested.add(id);
    }
    expect(requested.size).toBe(SCALE_BOOKS);

    await page.getByTestId("hardcover-rebuild-close").click();
    await expect(page.getByTestId("hardcover-rebuild-dialog")).toHaveCount(0);
  });
});
