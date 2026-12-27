import { expect, test } from "@playwright/test";
import { completeOnboarding, createNamedBot, rpc, signup } from "./helpers";

test("project chats keep a shared folder and the three sidebar lists collapse independently", async ({
  page,
}, testInfo) => {
  await signup(page, `projects-${Date.now()}@saygoru.test`, "password12", "Project QA");
  const skipModel = page.getByRole("button", { name: "Set up later", exact: true });
  if (
    await skipModel.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false,
    )
  )
    await skipModel.click();
  await completeOnboarding(page);
  const first = await createNamedBot(page, "Engineer");
  const second = await createNamedBot(page, "Reviewer");
  await rpc(page, "groups/create", { name: "Team lounge", botIds: [first, second] });
  await page.reload();
  await page.getByTestId("create-menu-trigger").click();
  await page.getByTestId("create-new-project").click();
  const panel = page.getByTestId("side-panel");
  await panel.getByPlaceholder("Name this project").fill("Dev work");
  await panel.getByLabel("Folder name").fill("project-qa");
  await panel.getByRole("checkbox", { name: "Add Engineer to the group" }).click();
  await panel.getByRole("checkbox", { name: "Add Reviewer to the group" }).click();
  await panel.getByRole("button", { name: "Create project", exact: true }).click();
  await page.waitForURL(/\/app\/g\//);
  const sidebar = page.locator("aside").first();
  const engineer = sidebar.getByRole("button", { name: /^Engineer/ }).first();
  const lounge = sidebar.getByRole("button", { name: /^Team lounge/ }).first();
  const project = sidebar.getByRole("button", { name: /^Dev work/ }).first();
  await sidebar.getByRole("button", { name: "Collapse Personal chats", exact: true }).click();
  await expect(engineer).toBeHidden();
  await expect(lounge).toBeVisible();
  await expect(project).toBeVisible();
  await sidebar.getByRole("button", { name: "Collapse Group chats", exact: true }).click();
  await page.reload();
  await expect(project).toBeVisible();
  await expect(lounge).toBeHidden();
  await expect(engineer).toBeHidden();
  await sidebar.getByRole("button", { name: "Expand Personal chats", exact: true }).click();
  await expect(engineer).toBeVisible();
  await expect(lounge).toBeHidden();
  await page.getByTestId("bot-settings-trigger").click();
  await expect(panel.locator("code")).toContainText("/shared/projects/project-qa");
  await page.screenshot({ path: testInfo.outputPath("projects.png") });
  await panel.getByRole("button", { name: "Close panel" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await sidebar.getByRole("button", { name: "Collapse Projects", exact: true }).click();
  await expect(project).toBeHidden();
  await expect(engineer).toBeVisible();
  await sidebar.getByRole("button", { name: "Expand Group chats", exact: true }).click();
  await expect(lounge).toBeVisible();
});
