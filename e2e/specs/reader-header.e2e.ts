import type { ElectronApplication } from "playwright";

import { expect, test, type Page } from "../fixtures/electron-app.js";
import { seededBookTitles } from "../setup/fixtures.js";

import { openInReader, returnToLibrary } from "./helpers.js";

/**
 * Reader header geometry (issue tuxbooks-8ahd): the book title shares one
 * header row with the reader controls, so at any window width its box must
 * stay clear of both control groups, stay centered on the header, and
 * truncate progressively instead of overlapping — the full title stays
 * discoverable through a hover tooltip.
 *
 * This needs the real layout engine: the failure mode is a box intersection
 * between the centered title and the fixed-width control groups, which no
 * mocked DOM can reproduce (same reasoning as the library grid geometry
 * suite, tuxbooks-on71).
 */

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface HeaderReport {
  title: Rect;
  titleCenter: number;
  headerCenter: number;
  truncated: boolean;
  overlaps: { id: string }[];
}

/** Long title fixture: pinned by seededBookTitles.longTitlePdf. */
const LONG_TITLE = seededBookTitles.longTitlePdf;

function setBounds(
  electronApp: ElectronApplication,
  bounds: { width?: number; height?: number },
): Promise<void> {
  return electronApp.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0].setBounds(bounds);
  }, bounds);
}

/**
 * Pairwise box report for the reader header: title box, truncation state,
 * centering, and every control the title box intersects. Callers must let
 * the viewport settle first (resizeTo does).
 */
async function headerReport(page: Page): Promise<HeaderReport> {
  return page.evaluate(() => {
    const EPSILON_PX = 0.5;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const intersects = (a: Rect, b: Rect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > EPSILON_PX &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > EPSILON_PX;
    const title = document.querySelector<HTMLElement>('[data-testid="reader-title"]');
    const header = title?.closest("header");
    if (!title || !header) throw new Error("reader header not mounted");
    const titleRect = box(title);
    const headerRect = box(header);
    const overlaps = [...header.querySelectorAll("button, input, [role='combobox']")]
      .filter((el) => intersects(titleRect, box(el)))
      .map((el) => ({ id: el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? "" }));
    return {
      title: titleRect,
      titleCenter: (titleRect.left + titleRect.right) / 2,
      headerCenter: (headerRect.left + headerRect.right) / 2,
      truncated: title.scrollWidth > title.clientWidth,
      overlaps,
    };
  });
}

/** Drive the window to a size and wait until the renderer agrees on it. */
async function resizeTo(
  page: Page,
  electronApp: ElectronApplication,
  width: number,
  height: number,
): Promise<void> {
  await setBounds(electronApp, { width, height });
  await expect.poll(() => page.evaluate(() => window.innerWidth), { timeout: 5000 }).toBe(width);
  // One layout+paint frame after the viewport settles, so the header boxes are current.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

test.describe("reader header title", () => {
  test("stays clear of the controls and centered at every width (PDF)", async ({
    page,
    electronApp,
  }) => {
    await openInReader(page, `${LONG_TITLE} (PDF)`);
    await expect(page.getByTestId("reader-title")).toBeVisible();

    await resizeTo(page, electronApp, 1800, 1000);
    const wide = await headerReport(page);
    expect(wide.overlaps).toEqual([]);
    expect(wide.truncated).toBe(false);
    expect(Math.abs(wide.titleCenter - wide.headerCenter)).toBeLessThanOrEqual(2);

    // The app's default startup size: where the old header overlapped.
    await resizeTo(page, electronApp, 1280, 820);
    const narrowed = await headerReport(page);
    expect(narrowed.overlaps).toEqual([]);
    expect(narrowed.truncated).toBe(true);
    expect(Math.abs(narrowed.titleCenter - narrowed.headerCenter)).toBeLessThanOrEqual(2);

    await resizeTo(page, electronApp, 1000, 700);
    const tight = await headerReport(page);
    expect(tight.overlaps).toEqual([]);
    expect(Math.abs(tight.titleCenter - tight.headerCenter)).toBeLessThanOrEqual(2);

    // The window-size floor: the left toolbar's reach is at its largest
    // relative to the header, so "controls win" must hold even here.
    await resizeTo(page, electronApp, 900, 600);
    const floor = await headerReport(page);
    expect(floor.overlaps).toEqual([]);
    expect(Math.abs(floor.titleCenter - floor.headerCenter)).toBeLessThanOrEqual(2);
    expect(floor.truncated).toBe(true);

    // Truncation keeps the full title discoverable on hover — after the
    // app-wide 500ms delay, not instantly.
    await page.getByTestId("reader-title").hover();
    await page.waitForTimeout(200);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(page.getByRole("tooltip")).toHaveText(LONG_TITLE);

    // Leave the worker's shared window at the default size for later specs.
    await resizeTo(page, electronApp, 1280, 820);
    await returnToLibrary(page);
  });
});
