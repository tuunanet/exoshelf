import { expect, type ElectronApplication, type Page } from "@playwright/test";

import type { HardcoverFixtureScenario } from "../../tests/support/hardcover/fixtureState.js";
import type { FixtureHardcoverServer } from "../../tests/support/hardcover/fixtureServer.js";

export async function installFakeHardcoverBrowser(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const target = shell as unknown as {
      openExternal: (url: string) => Promise<void>;
    };
    target.openExternal = async (url: string) => {
      const authorize = await fetch(url, { redirect: "manual" });
      const location = authorize.headers.get("location");
      if (!location) throw new Error("fake Hardcover browser: authorize did not redirect");
      await fetch(location);
    };
  });
}

export async function openHardcoverSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByTestId("settings-view")).toBeVisible();
  await page.getByRole("button", { name: "Connected accounts" }).click();
  await page.getByRole("tab", { name: "Hardcover" }).click();
  await expect(page.getByTestId("hardcover-settings")).toBeVisible();
}

export async function closeHardcoverSettings(page: Page): Promise<void> {
  if ((await page.getByTestId("settings-window").count()) === 0) return;
  const close = page.getByRole("button", { name: "Close settings" });
  if ((await close.count()) > 0) await close.click();
  await expect(page.getByTestId("settings-window")).toHaveCount(0);
}

export async function enableHardcover(page: Page): Promise<void> {
  const toggle = page.getByTestId("hardcover-enabled");
  if (!(await toggle.isChecked())) await toggle.click();
  await expect(toggle).toBeChecked();
}

export async function signInHardcover(page: Page, username = "Reader"): Promise<void> {
  await openHardcoverSettings(page);
  await enableHardcover(page);
  await page.getByTestId("hardcover-sign-in").click();
  await expect(page.getByTestId("hardcover-username")).toHaveText(username, {
    timeout: 30000,
  });
}

export async function signOutHardcover(page: Page): Promise<void> {
  // A hold banner or a previous assertion may have left settings open.
  if ((await page.getByTestId("settings-window").count()) === 0) {
    await openHardcoverSettings(page);
  }
  await page.getByTestId("hardcover-sign-out").click();
  await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
}

/** Record the future-only sync decision for the signed-in account. */
export async function chooseFutureOnlySync(page: Page): Promise<void> {
  await page.getByTestId("hardcover-sync-future").click();
  await expect(page.getByTestId("hardcover-sync-state")).toHaveText("Future-only sync is on.");
}

export async function resetHardcoverApp(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const bridge = window.exoshelf;
    if (!bridge) throw new Error("preload bridge is unavailable");
    await bridge.hardcoverSignOut().catch(() => {});
    await bridge.invoke("hardcover_set_enabled", { enabled: false });
    const books = (await bridge.invoke("list_books", {})) as Array<{ id: number }>;
    for (const book of books) {
      await bridge.invoke("reset_book_reading_data", { bookId: book.id });
    }
  });
  await page.reload();
  await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("library-view")).toBeVisible({ timeout: 30000 });
}

export async function prepareHardcoverTest(
  page: Page,
  server: FixtureHardcoverServer | null,
  scenario: HardcoverFixtureScenario,
): Promise<void> {
  if (server === null) throw new Error("hardcover fixture server is not running");
  server.reset(scenario);
  server.clearRequests();
  await resetHardcoverApp(page);
}
