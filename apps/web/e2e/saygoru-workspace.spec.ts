import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { openNewGroup, openWizardForNewBot } from "./helpers";

test("register, save specialized agents in the wizard, and reopen their group after sign-in", async ({
  page,
  context,
}) => {
  const email = `workspace-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(20).toString("hex");
  await page.goto("/");
  await page.getByRole("link", { name: "Create your workspace" }).click();
  await page.getByPlaceholder("Your name").fill("Workspace test");
  await page.getByPlaceholder("Your email address").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  const later = page.getByRole("button", { name: "Set up later" });
  await later
    .or(page.getByRole("button", { name: "Create agent manually" }))
    .first()
    .waitFor();
  if (await later.isVisible()) await later.click();

  await expect(page.locator('[data-shape="Round"][data-color="#EF4444"]').first()).toBeVisible();

  // Exercise the transient working row without invoking a model provider.
  const threadRoute = "**/rpc/bootstrap";
  await page.route(threadRoute, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const thread = body.json.thread;
    const now = new Date().toISOString();
    const running = {
      id: "wizard-preview-run",
      threadId: thread.threadId,
      botId: thread.botId,
      taskId: "wizard-preview-task",
      status: "running",
      trigger: "user",
      modelProvider: null,
      modelId: null,
      error: null,
      routineId: null,
      startedAt: now,
      createdAt: now,
      completedAt: null,
    };
    await route.fulfill({
      response,
      json: {
        ...body,
        json: { ...body.json, thread: { ...thread, run: running, activeRuns: [running] } },
      },
    });
  });
  await page.reload();
  await expect(
    page.getByRole("status").locator('[data-shape="Round"][data-color="#EF4444"]'),
  ).toBeVisible();
  await page.unroute(threadRoute);
  await page.reload();

  for (const name of ["Editor", "Researcher"]) {
    if (name === "Researcher") await openWizardForNewBot(page);
    await page.getByRole("button", { name: "Create agent manually" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await dialog.getByLabel("Agent instructions").fill(`Act as the team's ${name.toLowerCase()}.`);
    await dialog.getByRole("button", { name: "Pebble", exact: true }).click();
    await dialog.getByRole("button", { name: "Sea Glass", exact: true }).click();
    await expect(dialog.locator('svg[width="96"]')).toHaveAttribute("data-color", "#79D8B9");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("combobox", { name: `Message ${name}` })).toBeVisible();
    await expect(page.locator('[data-color="#79D8B9"][data-shape="Pebble"]').first()).toBeVisible();
  }

  await openNewGroup(page);
  await page.locator("label:has-text('Name') input").fill("Editorial team");
  for (const name of ["Editor", "Researcher"]) {
    await page.getByRole("checkbox", { name: `Add ${name} to the group` }).click();
  }
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await page.waitForURL(/\/app\/g\/[^/]+$/);
  const group = page.url();
  await context.clearCookies();
  await page.goto("/sign-in");
  await page.getByPlaceholder("Your email address").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app/);
  await page.goto(group);
  await expect(page.getByRole("combobox", { name: "Message Editorial team" })).toBeVisible();
});
