import { expect, test, type Page } from "../fixtures/electron-app.js";

import { seededBookTitles } from "../setup/fixtures.js";
import { ensureLibrary, openBookDetail, waitForLibraryView } from "./helpers.js";

/**
 * The "Link another edition?" dialog (ADR 0014 D9). The candidate list is a
 * filterable picker, so a large library never depends on an unfiltered
 * dropdown, and the collection scope narrows the list by membership. Wide
 * labels must not push controls outside the panel either; the min-content
 * trap behind that lives on DialogContent in dialog.tsx. jsdom performs no
 * layout, so only real Chromium can pin the geometry, like the library-grid
 * and metadata chip invariants.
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
      panel.querySelectorAll<HTMLElement>('[data-testid="link-edition-search"], button'),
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

/** Open the detail view's editions section and its dialog. */
async function openLinkEditionDialog(page: Page): Promise<void> {
  await ensureLibrary(page);
  await openBookDetail(page, `${seededBookTitles.epub} (EPUB)`);
  const trigger = page.getByTestId("detail-link-edition");
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  await expect(page.getByTestId("link-edition-dialog")).toBeVisible();
  // The picker renders once the candidates (all other seeded books) have loaded.
  await expect(page.getByTestId("link-edition-search")).toBeVisible();
  await expect(page.getByRole("option").first()).toBeVisible();
}

test.describe("linked editions", () => {
  /**
   * The candidate list holds the long-title fixture book, so a wide label is
   * always present. No control may paint outside the dialog panel, and both
   * footer buttons stay visible regardless of candidate title lengths.
   */
  test("keeps the link-edition dialog controls inside the dialog panel", async ({ page }) => {
    await openLinkEditionDialog(page);

    await expect(page.getByTestId("link-edition-cancel")).toBeVisible();
    await expect(page.getByTestId("link-edition-confirm")).toBeVisible();
    expect(await controlsOutsidePanel(page)).toEqual([]);

    await page.getByTestId("link-edition-cancel").click();
    await expect(page.getByTestId("link-edition-dialog")).toBeHidden();
  });

  /**
   * The search field narrows candidates to the displayed label, so a reader
   * with hundreds of books can find the other edition by name instead of
   * scrolling an unfiltered dropdown.
   */
  test("filters candidates by a title fragment from the search field", async ({ page }) => {
    await openLinkEditionDialog(page);

    const search = page.getByTestId("link-edition-search");
    await search.fill("deliberately long");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option")).toContainText(
      "A Deliberately Long Fixture Title That Stays Clear Of The Reader Controls",
    );

    // A different fragment picks a different single book, and clearing the
    // field brings the unfiltered list back.
    await search.fill("odd sizes");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option")).toContainText("Odd Sizes");
    await search.fill("");
    await expect(page.getByRole("option").first()).toBeVisible();
    expect(await page.getByRole("option").count()).toBeGreaterThan(1);

    await page.getByTestId("link-edition-cancel").click();
    await expect(page.getByTestId("link-edition-dialog")).toBeHidden();
  });

  /**
   * The collection scope narrows the candidate pool to the books of the
   * chosen collections; "All collections" restores the unscoped list,
   * detached Reading history records included. The collection is created
   * over the real bridge, then the window reloads so the app's own collection
   * load feeds the scope list — collection RPCs emit no library-changed
   * event, so an invoke-created collection is invisible to a live app until
   * it reloads (the same reason collections-journey pairs its bridge cleanup
   * with page.reload()).
   */
  test("narrows candidates to a chosen collection and restores them under All", async ({
    page,
  }) => {
    await ensureLibrary(page);

    // One scoped collection holding only the minimal manual.
    const { collectionId, manualId, longId } = await page.evaluate(async () => {
      const books = (await window.exoshelf!.invoke("list_books", {})) as {
        id: number;
        title: string;
      }[];
      const manual = books.find((book) => book.title === "A Minimal Manual");
      if (manual === undefined) throw new Error("the manual fixture is not in the library");
      const longBook = books.find((book) =>
        book.title.startsWith("A Deliberately Long Fixture Title"),
      );
      if (longBook === undefined) throw new Error("the long-title fixture is not in the library");
      const collection = (await window.exoshelf!.invoke("create_collection", {
        name: "Edition scope",
      })) as { id: number };
      await window.exoshelf!.invoke("add_book_to_collection", {
        bookId: manual.id,
        collectionId: collection.id,
      });
      return { collectionId: collection.id, manualId: manual.id, longId: longBook.id };
    });
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
    await waitForLibraryView(page);

    await openLinkEditionDialog(page);
    const scopeBox = page.getByTestId(`link-edition-scope-${collectionId}`);
    await expect(scopeBox).toBeVisible({ timeout: 30000 });
    await scopeBox.click();

    // Scoped: the manual is a member and stays; the unaffiliated long-title
    // book drops out, detached records included.
    await expect(page.getByTestId(`link-edition-option-${manualId}`)).toBeVisible();
    await expect(page.getByTestId(`link-edition-option-${longId}`)).toHaveCount(0);
    await expect(
      page.getByText(/Detached Reading history records belong to no collection/),
    ).toBeVisible();

    // The scope composes with the search field: scoped and searching for the
    // long title cannot resurrect a book the scope removed.
    const search = page.getByTestId("link-edition-search");
    await search.fill("deliberately");
    await expect(page.getByTestId("link-edition-no-match")).toBeVisible();
    await search.fill("minimal");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByTestId(`link-edition-option-${manualId}`)).toBeVisible();
    await search.fill("");

    await page.getByTestId("link-edition-scope-all").click();
    await expect(page.getByTestId(`link-edition-option-${manualId}`)).toBeVisible();
    await expect(page.getByTestId(`link-edition-option-${longId}`)).toBeVisible();

    await page.getByTestId("link-edition-cancel").click();
    await expect(page.getByTestId("link-edition-dialog")).toBeHidden();

    // Leave no collections behind when a retry reuses the phase database.
    await page.evaluate(async (id) => {
      await window.exoshelf!.invoke("delete_collection", { collectionId: id });
    }, collectionId);
  });
});
