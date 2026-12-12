import { expect, test, type Page } from "../fixtures/electron-app.js";

import { seededBookTitles } from "../setup/fixtures.js";
import { ensureLibrary, openBookDetail } from "./helpers.js";

/**
 * The "Link another edition?" dialog (ADR 0014 D9). A wide candidate option
 * label must not push the select or the footer buttons outside the dialog
 * panel; the min-content trap behind that lives on DialogContent in
 * dialog.tsx. jsdom performs no layout, so only real Chromium can pin this,
 * like the library-grid and metadata chip invariants.
 */

/** Box-coordinate slack for antialiasing and fractional pixels. */
const SUBPIXEL_TOLERANCE_PX = 0.5;

/**
 * Dialog controls that reach past the dialog panel's edge. Text metrics set
 * intrinsic widths; the fallback font would measure differently.
 */
async function controlsOutsidePanel(page: Page): Promise<string[]> {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate((tolerance) => {
    const panel = document.querySelector<HTMLElement>('[data-testid="link-edition-dialog"]');
    if (!panel) throw new Error("link-edition dialog is not rendered");
    const box = panel.getBoundingClientRect();
    return Array.from(
      panel.querySelectorAll<HTMLElement>('[data-testid="link-edition-select"], button'),
    )
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.right > box.right + tolerance || rect.left < box.left - tolerance)
        );
      })
      .map(
        (control) => control.getAttribute("data-testid") ?? control.textContent ?? control.tagName,
      );
  }, SUBPIXEL_TOLERANCE_PX);
}

test.describe("linked editions", () => {
  /**
   * The candidate list holds the long-title fixture book, so the widest
   * option label decides the select's intrinsic width. No control may
   * paint outside the dialog panel: the select and both footer buttons
   * must stay inside it regardless of how long the candidate titles are.
   */
  test("keeps the link-edition dialog controls inside the dialog panel", async ({ page }) => {
    await ensureLibrary(page);
    await openBookDetail(page, `${seededBookTitles.epub} (EPUB)`);

    const trigger = page.getByTestId("detail-link-edition");
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await expect(page.getByTestId("link-edition-dialog")).toBeVisible();
    // Rendered only once the candidates (all other seeded books) have loaded.
    await expect(page.getByTestId("link-edition-select")).toBeVisible();
    await expect(page.getByTestId("link-edition-cancel")).toBeVisible();
    await expect(page.getByTestId("link-edition-confirm")).toBeVisible();

    expect(await controlsOutsidePanel(page)).toEqual([]);

    await page.getByTestId("link-edition-cancel").click();
    await expect(page.getByTestId("link-edition-dialog")).toBeHidden();
  });
});
