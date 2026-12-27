import { describe, expect, it, vi } from "vitest";
import type * as SkillTools from "./skill-tools.js";

vi.mock("./skill-tools.js", async (importOriginal) => ({
  ...(await importOriginal<typeof SkillTools>()),
  skillCreateFromTool: vi.fn(async () => ({ ok: true, id: "skill-new", name: "Standup" })),
}));

import { taskTools } from "./run-tools-tasks.js";

describe("skill_create", () => {
  it("turns a new skill on for the bot that made it", async () => {
    const update = vi.fn(async () => ({}));
    const bot = { id: "bot-1", enabledSkillIds: ["builtin:Plan"] };
    const result = await taskTools.skill_create!(
      {
        deps: { prisma: { bot: { update } } },
        run: { spaceId: "space-1", userId: "user-1" },
        bot,
      } as never,
      {
        name: "skill_create",
        args: { name: "Standup", description: "Prepare standup notes", body: "steps" },
        finish: async (value: unknown) => value,
      } as never,
    );
    expect(result).toMatchObject({ ok: true, id: "skill-new" });
    expect(update).toHaveBeenCalledWith({
      where: { id: "bot-1" },
      data: { enabledSkillIds: { push: "skill-new" } },
    });
    expect(bot.enabledSkillIds).toEqual(["builtin:Plan", "skill-new"]);
  });
});
