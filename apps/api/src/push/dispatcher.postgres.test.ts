import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@saygoru/db";
import {
  appendEvent,
  asSystem,
  createDb,
  createThreadMessage,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@saygoru/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPushService } from "./dispatcher.js";
import type { PushMessage } from "./messages.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("push dispatcher (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let tenant: { spaceId: string; userId: string };
  let botId: string;
  let threadId: string;
  let groupId: string;
  let groupThreadId: string;
  let otherUserId: string;
  let sessionId: string;
  let otherSessionId: string;
  async function sessionFor(userId: string) {
    return (
      await system.session.create({
        data: {
          id: randomUUID(),
          token: randomUUID(),
          userId,
          expiresAt: new Date(Date.now() + 86400000),
        },
      })
    ).id;
  }

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  const provision = (address: string) =>
    runAsSystem("test fixture", () =>
      provisionMessagingIdentity(
        prisma,
        { provider: "test", address },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ),
    );
  beforeEach(async () => {
    const identity = await provision(`push-${randomUUID()}`);
    ({ botId, threadId } = identity);
    tenant = { spaceId: identity.spaceId, userId: identity.userId };
    await system.bot.update({ where: { id: botId }, data: { name: "Cyber Security" } });
    const group = await system.chatGroup.create({
      data: {
        spaceId: tenant.spaceId,
        userId: tenant.userId,
        name: "Launch",
        members: { create: [{ botId }] },
        thread: { create: { spaceId: tenant.spaceId, userId: tenant.userId } },
      },
      include: { thread: true },
    });
    groupId = group.id;
    groupThreadId = group.thread!.id;
    // Someone else with a device, whose agents must never reach this user's phone.
    otherUserId = (await provision(`push-other-${randomUUID()}`)).userId;
    sessionId = await sessionFor(tenant.userId);
    otherSessionId = await sessionFor(otherUserId);
  });
  afterEach(async () => {
    for (const userId of [tenant?.userId, otherUserId].filter(Boolean)) {
      await system.messagingIdentity.deleteMany({ where: { userId } });
      await system.user.deleteMany({ where: { id: userId } });
    }
    await system.organization.deleteMany({ where: { id: tenant.spaceId } });
  });
  afterAll(async () => {
    await close?.();
  });

  async function botSays(text: string, thread = threadId) {
    await runAsTenant(tenant, async () => {
      const blocks = [{ kind: "text" as const, text }];
      const message = await createThreadMessage(prisma, {
        threadId: thread,
        botId,
        role: "bot",
        blocks,
      });
      await appendEvent(prisma, {
        spaceId: tenant.spaceId,
        threadId: thread,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "bot", blocks },
      });
    });
  }

  function service() {
    const sent: { endpoint: string; message: PushMessage }[] = [];
    const push = createPushService({
      prisma,
      keys: { publicKey: "p", privateKey: "k", subject: "mailto:test@example.test" },
      autoStart: false,
      startedAt: new Date(Date.now() - 60_000),
      send: async (subscription, message) => {
        sent.push({ endpoint: subscription.endpoint, message });
        return { statusCode: 201 };
      },
    });
    return { push, sent };
  }

  it("pushes an agent's reply to the owner's devices only, once, with the unread badge", async () => {
    const { push, sent } = service();
    await push.subscribe(tenant.userId, sessionId, {
      endpoint: "https://push.test/mine",
      p256dh: "a",
      auth: "b",
      userAgent: "",
    });
    await push.subscribe(otherUserId, otherSessionId, {
      endpoint: "https://push.test/theirs",
      p256dh: "a",
      auth: "b",
      userAgent: "",
    });
    await botSays("Patched the server.");
    await botSays("Standup in five.", groupThreadId);

    await push.tick();
    await push.tick();

    expect(sent.map((item) => item.endpoint)).toEqual([
      "https://push.test/mine",
      "https://push.test/mine",
    ]);
    expect(sent[0]?.message).toMatchObject({
      kind: "reply",
      title: "Cyber Security",
      body: "Patched the server.",
      url: `/app/${botId}`,
    });
    expect(sent[1]?.message).toMatchObject({
      title: "Cyber Security · Launch",
      url: `/app/g/${groupId}`,
    });
    expect(sent[1]?.message.badge).toBe(2);
  });

  it("claims a reply once across competing API replicas", async () => {
    const first = service();
    const second = service();
    await first.push.subscribe(tenant.userId, sessionId, {
      endpoint: "https://push.test/mine",
      p256dh: "a",
      auth: "b",
      userAgent: "",
    });
    await botSays("Only one notification.");
    await Promise.all([first.push.tick(), second.push.tick()]);
    expect([...first.sent, ...second.sent].map((item) => item.message.body)).toEqual([
      "Only one notification.",
    ]);
  });

  it("delivers only to remaining signed-in devices after a session is revoked", async () => {
    const { push, sent } = service();
    for (const [id, name] of [
      [sessionId, "shared"],
      [await sessionFor(tenant.userId), "phone"],
    ] as const) {
      await push.subscribe(tenant.userId, id, {
        endpoint: `https://push.test/${name}`,
        p256dh: "a",
        auth: "b",
        userAgent: "",
      });
    }
    await system.session.delete({ where: { id: sessionId } });
    await botSays("Private reply.");
    await push.tick();
    expect(sent.map((item) => item.endpoint)).toEqual(["https://push.test/phone"]);
  });

  it("stays quiet for the chat on screen and drops a subscription the browser gave up", async () => {
    const { push, sent } = service();
    await push.subscribe(tenant.userId, sessionId, {
      endpoint: "https://push.test/mine",
      p256dh: "a",
      auth: "b",
      userAgent: "",
    });
    await service().push.presence(tenant.userId, sessionId, `bot:${botId}`, true);
    await botSays("You're already reading this.");
    await push.tick();
    expect(sent).toHaveLength(0);

    const gone = createPushService({
      prisma,
      keys: { publicKey: "p", privateKey: "k", subject: "mailto:test@example.test" },
      autoStart: false,
      send: async () => {
        throw Object.assign(new Error("Gone"), { statusCode: 410 });
      },
    });
    await gone.sendToUser(tenant.userId, {
      kind: "test",
      title: "t",
      body: "b",
      tag: "t",
      url: "/app",
    });
    expect(await push.devices(tenant.userId)).toBe(0);
  });
});
