import { createRouterClient } from "@orpc/server";
import type { Actor } from "@saygoru/contracts";
import {
  createDb,
  createRepos,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@saygoru/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("bot skills (PostgreSQL)", () => {
  it("turns optional skills on per bot, keeps core skills fixed, and copies them on duplicate", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(
        prisma,
        { provider: "sendblue", address: `bot-skills-fixture-${crypto.randomUUID()}` },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    const client = createRouterClient(createRouter({ prisma, env: {} } as unknown as RouterDeps), {
      context: { actor },
    });
    try {
      await runAsTenant(actor, async () => {
        const repos = createRepos(prisma);
        const input = { title: "", description: "", instructions: "", notifyOnFinish: true };
        const bot = await repos.createBot(actor, { ...input, name: "Writer" });
        const other = await repos.createBot(actor, { ...input, name: "Planner" });
        expect(bot.enabledSkillIds).toEqual([]);
        const skill = await prisma.agentSkill.create({
          data: {
            spaceId: actor.spaceId,
            userId: actor.userId,
            name: "Standup",
            description: "Prepare standup notes",
            content: "---\nname: Standup\ndescription: Prepare standup notes\n---\n\nsteps\n",
            source: "user",
            allSpaces: true,
          },
        });

        await client.bots.setSkill({ botId: bot.id, skillId: skill.id, enabled: true });
        // Turning a skill on twice keeps one entry.
        const on = await client.bots.setSkill({
          botId: bot.id,
          skillId: "builtin:Plan",
          enabled: true,
        });
        await client.bots.setSkill({ botId: bot.id, skillId: "builtin:Plan", enabled: true });
        expect(
          (await repos.listBots(actor)).find((row) => row.id === bot.id)?.enabledSkillIds,
        ).toEqual([skill.id, "builtin:Plan"]);
        expect(on.enabledSkillIds).toEqual([skill.id, "builtin:Plan"]);
        expect(
          (await repos.listBots(actor)).find((row) => row.id === other.id)?.enabledSkillIds,
        ).toEqual([]);

        await expect(
          client.bots.setSkill({ botId: bot.id, skillId: "builtin:Verify", enabled: false }),
        ).rejects.toThrow("Core skills are always on.");
        await expect(
          client.bots.setSkill({ botId: bot.id, skillId: "missing-skill", enabled: true }),
        ).rejects.toThrow();

        const copy = await client.bots.duplicate({ botId: bot.id });
        expect(copy.enabledSkillIds).toEqual([skill.id, "builtin:Plan"]);

        const off = await client.bots.setSkill({
          botId: bot.id,
          skillId: skill.id,
          enabled: false,
        });
        expect(off.enabledSkillIds).toEqual(["builtin:Plan"]);
      });
    } finally {
      await runAsSystem("test cleanup", async () => {
        await prisma.organization.delete({ where: { id: identity.spaceId } });
        await prisma.user.delete({ where: { id: identity.userId } });
      });
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
