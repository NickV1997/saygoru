import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openWizardForNewBot,
  rpc,
  signup,
  WIZARD_FIRST_BOT_PROMPT,
} from "./helpers";

test("the first bot is made in the Wizard's chat, which stays out of the bot list", async ({
  page,
}, testInfo) => {
  await signup(page, `wizard-${Date.now()}@saygoru.test`, "password12", "Robin");
  await page.waitForURL(/\/app\/[^/]+$/, { timeout: 20_000 });
  await expect(page.getByText(WIZARD_FIRST_BOT_PROMPT)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Message Wizard" })).toBeEditable();
  await page.mouse.move(1, 1);
  await captureScreenshot(page, testInfo, "wizard-first-bot");

  const navigation = await rpc<{ current: { bots: unknown[]; wizard: { id: string } | null } }>(
    page,
    "spaces/list",
    {},
  );
  expect(navigation.current.bots).toHaveLength(0);
  expect(navigation.current.wizard?.id).toBe(new URL(page.url()).pathname.split("/").at(-1));
  // Reopening asks once, not again.
  await page.reload();
  await expect(page.getByText(WIZARD_FIRST_BOT_PROMPT)).toHaveCount(1);
});

test("New bot opens the Wizard ready for the next bot", async ({ page }, testInfo) => {
  await signup(page, `wizard-new-${Date.now()}@saygoru.test`, "password12", "Robin");
  await completeOnboarding(page);
  await openWizardForNewBot(page);
  await expect(page.getByText("What would you like your new agent to do?")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Message Wizard" })).toBeEditable();
  await expect(
    page
      .locator("aside")
      .first()
      .getByRole("button", { name: /^Wizard/ }),
  ).toHaveCount(0);
  await page.mouse.move(1, 1);
  await captureScreenshot(page, testInfo, "wizard-new-bot");
});

test("the sidebar logo reopens the member's existing Wizard conversation", async ({ page }) => {
  await signup(page, `wizard-logo-${Date.now()}@saygoru.test`, "password12", "Robin");
  await completeOnboarding(page);
  const { current } = await rpc<{ current: { wizard: { id: string } } }>(page, "spaces/list", {});
  const logo = page.getByRole("button", { name: "Chat with Wizard" });
  await logo.click();
  await expect(page).toHaveURL(new RegExp(`/app/${current.wizard.id}$`));
  await expect(page.getByRole("combobox", { name: "Message Wizard" })).toBeEditable();
  await expect(page.getByText(WIZARD_FIRST_BOT_PROMPT)).toHaveCount(1);
  await expect(page.getByText("What would you like your new agent to do?")).toHaveCount(0);
  await page.getByTestId("minimize-bots-sidebar").click();
  await logo.click();
  await expect(page.getByText(WIZARD_FIRST_BOT_PROMPT)).toHaveCount(1);
});
