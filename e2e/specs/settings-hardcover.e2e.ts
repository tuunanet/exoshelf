import { expect, test } from "../fixtures/electron-app.js";

/**
 * Settings > Connected accounts > Hardcover: the per-device switch starts off,
 * and turning it on while signed out reveals the Sign in action. Live sign-in
 * stays a manual check; this journey proves the switch hides and shows the
 * signed-out surface.
 */
test.describe("settings Hardcover tab", () => {
  test("hides and shows the signed-out surface with the switch", async ({ page }) => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByTestId("settings-view")).toBeVisible();
    await page.getByRole("button", { name: "Connected accounts" }).click();
    await page.getByRole("tab", { name: "Hardcover" }).click();

    const section = page.getByTestId("hardcover-settings");
    const toggle = page.getByTestId("hardcover-enabled");
    await expect(section).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByTestId("hardcover-sign-in")).toHaveCount(0);

    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(page.getByTestId("hardcover-sign-in")).toBeVisible();
    await expect(page.getByTestId("hardcover-error")).toHaveCount(0);

    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByTestId("hardcover-sign-in")).toHaveCount(0);
  });
});
