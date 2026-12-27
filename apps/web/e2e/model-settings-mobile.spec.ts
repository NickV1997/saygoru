import { expect, test } from "@playwright/test";
import { captureScreenshot, openUserSettings, signup } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("mobile model providers use menus and accept a keyless local server URL", async ({
  page,
}, testInfo) => {
  await page.route("**/rpc/me", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { json: Record<string, unknown> };
    await route.fulfill({ response, json: { json: { ...body.json, needsModel: false } } });
  });
  await page.route("**/rpc/integrationSetup/get", (route) =>
    route.fulfill({ json: { json: { canConfigure: false, needsSetup: false, providers: [] } } }),
  );
  await signup(page, `mobile-model-menu-${Date.now()}@saygoru.test`, "password12", "Example");
  await expect(page.getByRole("combobox", { name: /Message/ })).toBeEditable();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await openUserSettings(page, "models");

  await page
    .getByTestId("model-role-main")
    .getByRole("button", { name: /^Change / })
    .first()
    .click();
  let menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.locator("input")).toHaveCount(0);
  await menu.getByRole("menuitem", { name: /^OpenAI-compatible/ }).click();
  const connection = page.getByTestId("model-connection");
  await expect(connection.getByLabel("OpenAI-compatible server URL")).toBeEditable();
  await connection.getByRole("button", { name: "Close", exact: true }).click();

  await page
    .getByTestId("model-providers")
    .getByRole("button", { name: "Add provider", exact: true })
    .click();
  menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.locator("input")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
  await captureScreenshot(page, testInfo, "mobile-provider-menu");
  await menu.getByRole("menuitem", { name: "OpenAI-compatible", exact: true }).click();

  const baseUrl = "http://100.64.0.1:8081/v1";
  let probe: Record<string, unknown> | undefined;
  await page.route("**/rpc/models/probeOpenAiCompatible", (route) => {
    probe = route.request().postDataJSON().json;
    return route.fulfill({ json: { json: { models: ["local-fixture-model.gguf"] } } });
  });
  await connection.getByLabel("OpenAI-compatible server URL").fill(baseUrl);
  await connection.getByRole("button", { name: "Find models", exact: true }).click();
  await expect(connection.getByRole("combobox", { name: "Models from server" })).toHaveValue(
    "local-fixture-model.gguf",
  );
  expect(probe?.baseUrl).toBe(baseUrl);
  expect(probe?.apiKey ?? "").toBe("");
  await expect(connection.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await captureScreenshot(page, testInfo, "mobile-local-model-connection");
});
