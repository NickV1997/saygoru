import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openBotPanelTab, rpc, signup } from "./helpers";

/** Pairs a computer the way the desktop app does, with the signed-in session. */
async function pair(page: Page, name: string, platform: "darwin" | "linux") {
  const response = await page.request.post("/api/devices/pair", { data: { name, platform } });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { deviceId: string }).deviceId;
}

test("a bot is assigned one of the user's computers, and keeps it", async ({ page }, testInfo) => {
  await signup(page, `user-computers-${Date.now()}@saygoru.test`, "password12", "Computers");
  await completeOnboarding(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  const workstation = await pair(page, "Workstation", "linux");
  const mac = await pair(page, "Mac", "darwin");

  await openBotPanelTab(page, "Advanced");
  const settings = page.getByTestId("bot-settings");
  const computer = settings.locator('select[id$="-user-computer"]');
  // The panel reopens on the tab it was left on.
  const reload = async () => {
    await page.reload();
    await expect(settings.getByRole("tab", { name: "Advanced", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  };
  // Newest first. Neither has connected, so both show as offline and either can still be chosen.
  await expect(computer).toHaveValue("");
  await expect(computer.locator("option")).toHaveText([
    "Not set",
    "Mac (offline)",
    "Workstation (offline)",
  ]);
  await computer.selectOption(mac);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "bot-settings-user-computer");

  await reload();
  await expect(computer).toHaveValue(mac);

  // A removed computer stays chosen, so the bot never moves to another one on its own.
  const removed = await page.request.delete(`/api/devices/${mac}`);
  expect(removed.ok()).toBe(true);
  await reload();
  await expect(computer).toHaveValue(mac);
  await expect(computer.locator("option:checked")).toHaveText("Removed computer");
  const bots = await rpc<{ id: string; userDeviceId?: string | null }[]>(page, "bots/list", {});
  const assigned = bots.find((bot) => bot.userDeviceId === mac)!;
  await expect(
    rpc(page, "bots/setUserDevice", { botId: assigned.id, deviceId: mac }),
  ).rejects.toThrow("404");
  await computer.selectOption(workstation);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await reload();
  await expect(computer).toHaveValue(workstation);
});
