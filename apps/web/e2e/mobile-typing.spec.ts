import { expect, test } from "@playwright/test";
import { captureScreenshot } from "./helpers";

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

test("mobile typing fields stay large enough to avoid focus zoom", async ({ page }, testInfo) => {
  await page.route("**/api/auth/get-session**", (route) => route.fulfill({ json: null }));
  await page.route("**/api/auth/capabilities", (route) =>
    route.fulfill({
      json: { passwordAuth: true, sso: null, passwordReset: false, resetUrl: null },
    }),
  );
  await page.goto("/sign-up");
  for (const label of ["Name", "Email", "Password"]) {
    const field = page.getByLabel(label, { exact: true });
    await expect(field).toBeVisible();
    await field.tap();
    await expect(field).toBeFocused();
    expect(
      await field.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
    ).toBeGreaterThanOrEqual(16);
  }
  await page.getByLabel("Name", { exact: true }).fill("Example User");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Example User");
  expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
  await expect(page.locator('meta[name="viewport"]')).not.toHaveAttribute(
    "content",
    /user-scalable=no|maximum-scale=1(?:\D|$)/,
  );
  await captureScreenshot(page, testInfo, "mobile-typing");
});

test("compact chat credential fields remain readable while typing", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/gallery.html?scenario=secrets&theme=light");
  const fields = page.locator('input:not([type="checkbox"])');
  await expect(fields.first()).toBeVisible();
  for (const field of await fields.all()) {
    expect(
      await field.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
    ).toBeGreaterThanOrEqual(16);
  }
  await fields.first().tap();
  await fields.first().fill("123456");
  await expect(fields.first()).toHaveValue("123456");
  await expect(fields.first()).toBeFocused();
  await captureScreenshot(page, testInfo, "mobile-chat-typing");
});
