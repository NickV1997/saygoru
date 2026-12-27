import { expect, test } from "@playwright/test";
import { completeOnboarding, signup } from "./helpers";

test("finance credentials stay masked and can be removed on mobile", async ({
  page,
  browser,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signup(page, `finance-${Date.now()}@saygoru.test`, "password12", "Finance test");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/finance");
  await expect(page.getByRole("heading", { name: "Finance", exact: true })).toBeVisible();
  await page.getByLabel("Client ID").fill("fixture-client");
  await page.getByLabel("Secret", { exact: true }).fill("fixture-secret");
  await page.getByRole("button", { name: "Save credentials" }).click();
  await expect(page.getByRole("heading", { name: "Agent access" })).toBeVisible();
  await expect(page.getByLabel("Client ID")).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name: "Link an institution" })).toBeVisible();
  const edit = page.getByRole("button", { name: "Edit credentials" });
  await expect(edit).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("finance-mobile.png") });
  const other = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const otherPage = await other.newPage();
    await signup(
      otherPage,
      `finance-other-${Date.now()}@saygoru.test`,
      "password12",
      "Other finance test",
    );
    await otherPage.goto("/app/finance");
    await expect(otherPage.getByRole("button", { name: "Save credentials" })).toBeVisible();
    await expect(otherPage.getByRole("button", { name: "Link an institution" })).toHaveCount(0);
  } finally {
    await other.close();
  }
  await edit.click();
  await expect(page.getByLabel("Secret", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByLabel("Client ID")).toBeHidden();
  await edit.click();
  await page.getByRole("button", { name: "Forget credentials" }).click();
  await expect(page.getByRole("button", { name: "Save credentials" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Plaid opens from the normal Connect apps catalog", async ({ page }) => {
  await signup(page, `plaid-catalog-${Date.now()}@saygoru.test`, "password12", "Catalog QA");
  await completeOnboarding(page);
  await page.getByRole("button", { name: "Connect apps", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Integrations" });
  await dialog.getByRole("textbox", { name: "Search apps" }).fill("Plaid");
  await dialog.getByRole("button", { name: "Plaid", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/finance$/);
  await expect(page.getByRole("heading", { name: "Plaid credentials" })).toBeVisible();
});
