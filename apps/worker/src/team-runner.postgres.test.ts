import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hashUserDeviceToken } from "@saygoru/adapters";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@saygoru/db";
import { expect, it } from "vitest";
import { openTeamHistory } from "./team-history.js";

it.skipIf(!process.env.VERIFY_DATABASE)(
  "pins runs to the enrolled worker, catches up after downtime and verifies independent histories",
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "saygoru-two-lenovos-"));
    const db = createDb(process.env.DATABASE_URL!);
    const system = asSystem(db.prisma);
    const children: ChildProcess[] = [];
    let output = "";
    const address = randomUUID();
    const identity = await runAsSystem("team test", () =>
      provisionMessagingIdentity(
        db.prisma,
        {
          provider: "test",
          address,
        },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ),
    );
    const { userId, spaceId, threadId, botId } = identity;
    const launch = (config: string) => {
      const child = spawn(process.execPath, ["--import", "tsx", "apps/worker/src/index.ts"], {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        env: {
          ...process.env,
          SAYGORU_TEAM_ENROLLMENT: config,
          WAKEUP_DRIVER: "graphile",
          NODE_ENV: "test",
          AGENT_RUNTIME: "scripted",
          SANDBOX_PROVIDER: "fake",
          DATA_DIR: directory,
          LOG_LEVEL: "error",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout?.on("data", (data) => {
        output += data;
      });
      child.stderr?.on("data", (data) => {
        output += data;
      });
      children.push(child);
      return child;
    };
    async function until(check: () => Promise<boolean>) {
      const end = Date.now() + 45000;
      while (!(await check())) {
        if (Date.now() > end || children.some((p) => p.exitCode !== null))
          throw new Error("Team worker did not reach the expected state: " + output.slice(-1800));
        await delay(150);
      }
    }
    try {
      const laptops = await Promise.all(
        ["A", "B"].map(async (name) => {
          const token = randomUUID().replaceAll("-", "").repeat(2);
          const device = await system.userDevice.create({
            data: {
              userId,
              name,
              platform: process.platform,
              tokenHash: hashUserDeviceToken(token),
              runHost: true,
            },
          });
          const config = path.join(directory, name + ".json");
          await writeFile(config, JSON.stringify({ deviceId: device.id, token }), { mode: 0o600 });
          return { device, config };
        }),
      );
      const [first, second] = laptops as [(typeof laptops)[number], (typeof laptops)[number]];
      const enqueue = async (deviceId: string) => {
        await system.bot.update({ where: { id: botId }, data: { userDeviceId: deviceId } });
        const task = await system.task.create({
          data: { spaceId, userId, threadId, botId, prompt: "Hello", status: "queued" },
        });
        return system.run.create({
          data: {
            spaceId,
            userId,
            threadId,
            botId,
            taskId: task.id,
            status: "queued",
            trigger: "user",
          },
        });
      };
      const a = await enqueue(first.device.id);
      const b = await enqueue(second.device.id);
      expect(a.executionDeviceId).toBe(first.device.id);
      expect(b.executionDeviceId).toBe(second.device.id);
      launch(first.config);
      await until(
        async () =>
          (await system.run.findUniqueOrThrow({ where: { id: a.id } })).status === "completed",
      );
      expect((await system.run.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("queued");
      launch(second.config);
      await until(
        async () =>
          (await system.run.findUniqueOrThrow({ where: { id: b.id } })).status === "completed",
      );
      for (const id of [a.id, b.id])
        expect(await system.attempt.count({ where: { runId: id } })).toBe(1);
      const copy = openTeamHistory(path.join(directory, "verified.sqlite"), userId);
      try {
        await copy.sync(system, new AbortController().signal);
      } finally {
        copy.close();
      }
      expect(await system.teamHistory.count({ where: { userId } })).toBeGreaterThan(6);
    } finally {
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              child.once("exit", () => resolve());
              child.kill("SIGTERM");
              const timeout = setTimeout(() => child.kill("SIGKILL"), 6000);
              timeout.unref();
            }),
        ),
      );
      await system.messagingIdentity.deleteMany({ where: { userId } });
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120000,
);
