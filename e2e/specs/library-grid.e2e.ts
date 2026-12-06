import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "../fixtures/electron-app.js";
import { libraryDir } from "../setup/environment.js";
import { repoRoot } from "../setup/fixtures.js";

/**
 * Library grid card geometry (tuxbooks-on71, exoshelf#499).
 *
 * Blink lays out a <button> shrink-to-fit, floored at its content's
 * min-content width. The card's button has no intrinsic width of its own, so
 * without `w-full` one unbreakable title or author blows the card out over
 * its neighbours, and a cover-less book with a short title shrinks below its
 * cell. The invariant needs a real layout engine: jsdom reports no geometry.
 *
 * Own phase: the fixtures are imported at runtime through the watcher, which
 * must not shift the seeded suites' book counts.
 */
test.describe("library grid card geometry", () => {
  test("card buttons match their cell for unbreakable and cover-less books", async ({ page }) => {
    await page.getByTestId("empty-library").waitFor({ timeout: 30_000 });

    const overflowTitle = "twistformer_261126_Mieskolainen";

    // Two PDFs whose embedded /Title drives the card (the filename fallback
    // would humanize it): one unbreakable token, one two letters. The phase
    // has no PDFium, so both render placeholder covers.
    execFileSync("python3", [
      path.join(repoRoot, "scripts", "make-card-overflow-pdf.py"),
      path.join(libraryDir, `${overflowTitle}.pdf`),
      overflowTitle,
    ]);
    execFileSync("python3", [
      path.join(repoRoot, "scripts", "make-card-overflow-pdf.py"),
      path.join(libraryDir, "aa.pdf"),
      "aa",
    ]);

    // The watcher debounces for 600ms, then parses and publishes; the sidebar
    // stats name the book count, which the virtualized grid cannot.
    await expect(page.getByTestId("library-stats")).toContainText("2 books", {
      timeout: 60_000,
    });
    await expect(page.getByTestId("library-view")).toBeVisible();

    const result = await page.evaluate((token) => {
      const cards = [...document.querySelectorAll("[data-testid=book-card]")];
      const rows = cards.map((card) => {
        // The button paints; its cell never moves. Measure the button against it.
        const cell = card.parentElement?.getBoundingClientRect();
        const button = card.getBoundingClientRect();
        const title = card.querySelector("p");
        return {
          title: title?.textContent ?? "",
          buttonW: button.width,
          cellW: cell?.width ?? 0,
          left: button.left,
          right: button.right,
          top: button.top,
          bottom: button.bottom,
          clipped: title ? title.scrollWidth > title.clientWidth + 1 : false,
        };
      });
      const overlaps: string[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        for (let j = i + 1; j < rows.length; j += 1) {
          const a = rows[i];
          const b = rows[j];
          const sameBand = a.top < b.bottom - 1 && b.top < a.bottom - 1;
          const overlapX = a.left < b.right - 1 && b.left < a.right - 1;
          if (sameBand && overlapX) overlaps.push(`${a.title} over ${b.title}`);
        }
      }
      const mismatches = rows.filter(({ buttonW, cellW }) => Math.abs(buttonW - cellW) > 0.5);
      // The unbreakable title wraps inside its card instead of truncating.
      const unbreakable = rows.find((row) => row.title.includes(token));
      return {
        count: rows.length,
        mismatches,
        overlaps,
        unbreakableWraps: unbreakable ? !unbreakable.clipped : false,
      };
    }, overflowTitle);

    expect(result.count).toBe(2);
    expect(result.mismatches, "buttons must match their cell width").toEqual([]);
    expect(result.overlaps, "no card may paint over another").toEqual([]);
    expect(result.unbreakableWraps, "the unbreakable title wraps inside its card").toBe(true);
  });
});
