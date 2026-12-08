import { expect, test, type Page } from "../fixtures/electron-app.js";
import { seededBookTitles } from "../setup/fixtures.js";

import { openInReader } from "./helpers.js";
import { openReaderNavigation } from "./helpers.js";

/**
 * Reader navigation drawer geometry (issue tuxbooks-j355): the book title in
 * the drawer header must stay clear of the close button pinned to the
 * drawer's top-right corner at any title length. The drawer is a fixed 320px
 * sheet, so this does not depend on the window width; the long-title fixture
 * drives the wrap. Like the reader-header suite, this needs the real layout
 * engine: the failure mode is a box intersection.
 */

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const LONG_TITLE = seededBookTitles.longTitlePdf;

async function drawerTitleVsClose(page: Page): Promise<{
  overlaps: boolean;
  title: Rect | null;
  close: Rect | null;
  content: Rect | null;
  innerWidth: number;
  transform: string;
}> {
  return page.evaluate(() => {
    const EPSILON_PX = 0.5;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const title = document.querySelector('[data-slot="sheet-title"]');
    const close = document.querySelector('[data-slot="sheet-close"]');
    const content = document.querySelector('[data-slot="sheet-content"]');
    if (!title || !close)
      return {
        overlaps: false,
        title: null,
        close: null,
        content: null,
        innerWidth: window.innerWidth,
        transform: "",
      };
    const t = box(title);
    const c = box(close);
    const s = content ? box(content) : null;
    const transform = getComputedStyle(content!).transform;
    const overlaps =
      Math.min(t.right, c.right) - Math.max(t.left, c.left) > EPSILON_PX &&
      Math.min(t.bottom, c.bottom) - Math.max(t.top, c.top) > EPSILON_PX;
    return { overlaps, title: t, close: c, content: s, innerWidth: window.innerWidth, transform };
  });
}

/** Wait until the drawer's slide-in transform has fully settled. */
async function waitForDrawerSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const content = document.querySelector('[data-slot="sheet-content"]');
          return content ? getComputedStyle(content).transform : "missing";
        }),
      { timeout: 5000 },
    )
    .toBe("none");
}

test.describe("reader navigation drawer title", () => {
  test("stays clear of the close button with a long title", async ({ page }) => {
    await openInReader(page, `${LONG_TITLE} (PDF)`);
    await openReaderNavigation(page);
    await expect(page.getByTestId("reader-nav")).toBeVisible();
    await waitForDrawerSettled(page);

    const report = await drawerTitleVsClose(page);
    expect(report.title).not.toBeNull();
    expect(report.overlaps).toBe(false);
  });
});
