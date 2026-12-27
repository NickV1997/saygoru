import { randomUUID } from "node:crypto";
import type { Actor } from "@saygoru/contracts";
import type { PrismaClient } from "@saygoru/db";
import {
  asSystem,
  createDb,
  createTemporaryThread,
  deleteTemporaryThreads,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  sendUserMessage,
} from "@saygoru/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listSpaceRuns } from "./runs.js";
import { resolveThreadTarget } from "./thread-target.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("temporary chats (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let actor: Actor;
  let botId: string;
  let mainThreadId: string;

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  afterAll(() => close());

  const provision = (address: string) =>
    runAsSystem("test fixture", () =>
      provisionMessagingIdentity(
        prisma,
        { provider: "test", address },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ),
    );
  const asUser = <T>(work: () => Promise<T>) =>
    runAsTenant({ spaceId: actor.spaceId, userId: actor.userId }, work);

  beforeEach(async () => {
    const identity = await provision(`temp-${randomUUID()}`);
    botId = identity.botId;
    mainThreadId = identity.threadId;
    actor = {
      spaceId: identity.spaceId,
      userId: identity.userId,
      email: "owner@example.test",
      isDeploymentOwner: false,
    };
  });

  async function startAndSend() {
    const { id } = await asUser(() =>
      createTemporaryThread(prisma, { spaceId: actor.spaceId, userId: actor.userId, botId }),
    );
    const sent = await asUser(() =>
      sendUserMessage(prisma, {
        spaceId: actor.spaceId,
        threadId: id,
        botId,
        userId: actor.userId,
        blocks: [{ kind: "text", text: "remember I like tea" }],
        prompt: "remember I like tea",
        trigger: "user",
      }),
    );
    return { threadId: id, runId: sent.runId! };
  }

  it("is the same agent on its own thread, reachable only by its owner", async () => {
    const { threadId } = await startAndSend();
    const target = await asUser(() =>
      resolveThreadTarget(prisma, actor, { botId, temporaryThreadId: threadId }),
    );
    expect(target).toMatchObject({ kind: "bot", botId, threadId, temporary: true });
    expect(threadId).not.toBe(mainThreadId);

    // The agent's main chat is untouched.
    const main = await asUser(() => resolveThreadTarget(prisma, actor, { botId }));
    expect(main.threadId).toBe(mainThreadId);
    expect(await system.message.count({ where: { threadId: mainThreadId } })).toBe(0);

    // Another user cannot open it, even knowing the ids.
    const other = await provision(`temp-other-${randomUUID()}`);
    const stranger = { ...actor, spaceId: other.spaceId, userId: other.userId };
    await expect(
      runAsTenant({ spaceId: other.spaceId, userId: other.userId }, () =>
        resolveThreadTarget(prisma, stranger, { botId: other.botId, temporaryThreadId: threadId }),
      ),
    ).rejects.toThrow(/ended/);
  });

  it("keeps its runs out of the activity list", async () => {
    await startAndSend();
    const runs = await asUser(() => listSpaceRuns(prisma, actor, "active"));
    expect(runs).toHaveLength(0);
  });

  it("ends by stopping its run and deleting the conversation", async () => {
    const { threadId, runId } = await startAndSend();
    const scope = { spaceId: actor.spaceId, userId: actor.userId, botId, threadId };

    const first = await asUser(() => deleteTemporaryThreads(prisma, scope));
    expect(first.cancelledRunIds).toEqual([runId]);
    // The words are gone at once; the empty thread waits for the stopped run to wind down.
    expect(first.pending).toEqual([threadId]);
    expect(await system.message.count({ where: { threadId } })).toBe(0);
    expect((await system.run.findUnique({ where: { id: runId } }))?.status).toBe("cancelled");

    const second = await asUser(() => deleteTemporaryThreads(prisma, scope));
    expect(second).toMatchObject({ deleted: 1, pending: [] });
    expect(await system.thread.findUnique({ where: { id: threadId } })).toBeNull();
    expect(await system.run.findUnique({ where: { id: runId } })).toBeNull();
    expect(await system.bot.findUnique({ where: { id: botId } })).not.toBeNull();
  });

  it("sweeps only temporary chats older than the cutoff", async () => {
    const { threadId } = await startAndSend();
    await asUser(() => deleteTemporaryThreads(prisma, { spaceId: actor.spaceId, threadId }));
    const swept = await runAsSystem("test sweep", () =>
      deleteTemporaryThreads(prisma, { before: new Date(Date.now() - 60_000) }),
    );
    expect(swept.deleted).toBe(0);
    await runAsSystem("test sweep", () =>
      deleteTemporaryThreads(prisma, {
        before: new Date(Date.now() + 60_000),
        spaceId: actor.spaceId,
      }),
    );
    expect(await system.thread.findUnique({ where: { id: threadId } })).toBeNull();
    expect(await system.thread.findUnique({ where: { id: mainThreadId } })).not.toBeNull();
  });
});
