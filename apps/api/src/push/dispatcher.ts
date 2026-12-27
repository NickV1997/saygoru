import type { PrismaClient } from "@saygoru/db";
import { runAsTenant } from "@saygoru/db";
import { getLogger } from "@saygoru/logging";
import webpush from "web-push";
import {
  PUSH_EVENT_TYPES,
  type PushBot,
  type PushEvent,
  type PushMessage,
  type PushThread,
  pushMessageFor,
  threadKey,
} from "./messages.js";
import type { VapidKeys } from "./vapid.js";

const POLL_MS = 2_000;
/** A client that reported in this recently is still looking at its chat. */
const PRESENCE_TTL_MS = 45_000;
/** Push services forget a message they could not deliver after this. */
const TTL_SECONDS = 60 * 60 * 12;
/** A subscription that keeps failing for other reasons is dropped after this many tries. */
const MAX_FAILURES = 8;

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

type Send = (
  subscription: PushSubscriptionRow,
  message: PushMessage,
  urgency: "high" | "normal",
) => Promise<{ statusCode: number }>;

export interface PushService {
  publicKey: string;
  subscribe(
    userId: string,
    sessionId: string,
    input: { endpoint: string; p256dh: string; auth: string; userAgent: string },
  ): Promise<void>;
  unsubscribe(userId: string, endpoint: string): Promise<void>;
  devices(userId: string): Promise<number>;
  /** Sends to every device of the user; resolves to how many accepted it. */
  sendToUser(userId: string, message: PushMessage): Promise<number>;
  presence(userId: string, sessionId: string, key: string | null, visible: boolean): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Turns agent events into Web Push. Every couple of seconds it reads, for each user with a
 * subscribed device, the events since the last look in each of their Spaces, as that user
 * (row-level security applies), and pushes what is worth a notification.
 */
export function createPushService(deps: {
  prisma: PrismaClient;
  keys: VapidKeys;
  send?: Send;
  now?: () => number;
  pollMs?: number;
  autoStart?: boolean;
  /** Events before this are history. Defaults to startup, so a restart never re-sends. */
  startedAt?: Date;
}): PushService & { tick(): Promise<void> } {
  const now = deps.now ?? Date.now;
  const send: Send =
    deps.send ??
    ((subscription, message, urgency) =>
      webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        JSON.stringify(message),
        {
          vapidDetails: {
            subject: deps.keys.subject,
            publicKey: deps.keys.publicKey,
            privateKey: deps.keys.privateKey,
          },
          TTL: TTL_SECONDS,
          urgency,
          topic: undefined,
        },
      ));
  const cursors = new Map<string, { createdAt: Date; id: string }>();
  const startedAt = deps.startedAt ?? new Date(now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running: Promise<void> | undefined;

  function activeDevices(userId: string) {
    return { userId, session: { userId, expiresAt: { gt: new Date(now()) } } };
  }

  async function deliver(userId: string, message: PushMessage): Promise<number> {
    const subscriptions = await deps.prisma.pushSubscription.findMany({
      where: activeDevices(userId),
    });
    const urgency = message.kind === "reply" ? "normal" : "high";
    let sent = 0;
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await send(subscription, message, urgency);
          sent += 1;
          await deps.prisma.pushSubscription.update({
            where: { id: subscription.id },
            data: { lastSuccessAt: new Date(now()), failures: 0 },
          });
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          // 404/410: the browser dropped this subscription; 403 from Apple: keys changed.
          const gone = status === 404 || status === 410 || status === 403;
          if (gone || subscription.failures + 1 >= MAX_FAILURES) {
            await deps.prisma.pushSubscription
              .delete({ where: { id: subscription.id } })
              .catch(() => undefined);
          } else {
            await deps.prisma.pushSubscription
              .update({ where: { id: subscription.id }, data: { failures: { increment: 1 } } })
              .catch(() => undefined);
          }
          getLogger().warn("push delivery failed", { "http.status_code": status ?? 0, gone });
        }
      }),
    );
    return sent;
  }

  async function scanSpace(userId: string, spaceId: string) {
    const cursorKey = `${userId}:${spaceId}`;
    const cursor = cursors.get(cursorKey);
    const found = await runAsTenant({ spaceId, userId }, async () => {
      const events = await deps.prisma.event.findMany({
        where: {
          spaceId,
          ...(cursor
            ? {
                OR: [
                  { createdAt: { gt: cursor.createdAt } },
                  { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                ],
              }
            : { createdAt: { gte: startedAt } }),
          pushClaimed: false,
          type: { in: [...PUSH_EVENT_TYPES] },
          thread: { userId },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 200,
        select: {
          id: true,
          type: true,
          threadId: true,
          botId: true,
          runId: true,
          payload: true,
          createdAt: true,
        },
      });
      if (!events.length) return { events, threads: [], bots: [], unread: 0 };
      const [threads, bots, unread] = await Promise.all([
        deps.prisma.thread.findMany({
          // Temporary chats are open on screen and gone once closed: nothing to notify about.
          where: {
            id: { in: [...new Set(events.map((event) => event.threadId))] },
            temporaryBotId: null,
          },
          select: { id: true, botId: true, groupId: true, group: { select: { name: true } } },
        }),
        deps.prisma.bot.findMany({
          where: { id: { in: [...new Set(events.map((event) => event.botId))] } },
          select: { id: true, name: true, notifyOnFinish: true },
        }),
        deps.prisma.thread.count({
          where: { spaceId, userId, unread: true, temporaryBotId: null },
        }),
      ]);
      return { events, threads, bots, unread };
    });
    const last = found.events.at(-1);
    if (!found.events.length) return;
    const threads = new Map<string, PushThread>(
      found.threads.map((thread) => [
        thread.id,
        { botId: thread.botId, groupId: thread.groupId, groupName: thread.group?.name ?? null },
      ]),
    );
    const bots = new Map<string, PushBot>(found.bots.map((bot) => [bot.id, bot]));
    const questionRuns = new Set(
      found.events
        .filter((event) => event.type === "run.waiting_input" && event.runId)
        .map((event) => event.runId as string),
    );
    for (const event of found.events) {
      const thread = threads.get(event.threadId);
      const bot = bots.get(event.botId) ?? { name: "", notifyOnFinish: true };
      if (!thread) continue;
      const message = pushMessageFor(event as PushEvent, thread, bot, questionRuns);
      if (!message) continue;
      // Calls ring even on screen: the in-app ring may be muted or the tab asleep.
      // Commit ownership before the external send: only one API replica can win.
      const claim = await runAsTenant({ spaceId, userId }, () =>
        deps.prisma.event.updateMany({
          where: { id: event.id, spaceId, pushClaimed: false },
          data: { pushClaimed: true },
        }),
      );
      if (!claim.count) continue;
      const key = threadKey(thread);
      if (
        message.kind !== "call" &&
        key &&
        (await deps.prisma.pushSubscription.count({
          where: {
            ...activeDevices(userId),
            visibleThread: key,
            visibleAt: { gt: new Date(now() - PRESENCE_TTL_MS) },
          },
        }))
      )
        continue;
      await deliver(userId, { ...message, badge: found.unread });
    }
    if (last) cursors.set(cursorKey, { createdAt: last.createdAt, id: last.id });
  }

  async function tick() {
    const users = await deps.prisma.pushSubscription.findMany({
      where: { session: { expiresAt: { gt: new Date(now()) } } },
      distinct: ["userId"],
      select: { userId: true },
    });
    for (const { userId } of users) {
      const spaces = await deps.prisma.spaceMember.findMany({
        where: { userId },
        select: { spaceId: true },
      });
      for (const { spaceId } of spaces) {
        try {
          await scanSpace(userId, spaceId);
        } catch (error) {
          getLogger().error("push scan failed", error);
        }
      }
    }
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      running = tick()
        .catch((error) => getLogger().error("push dispatch failed", error))
        .finally(() => {
          running = undefined;
          schedule();
        });
    }, deps.pollMs ?? POLL_MS);
    timer.unref?.();
  }
  if (deps.autoStart !== false) schedule();

  return {
    publicKey: deps.keys.publicKey,
    tick,
    async subscribe(userId, sessionId, input) {
      await deps.prisma.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        create: { userId, sessionId, ...input },
        update: {
          userId,
          sessionId,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent,
          failures: 0,
        },
      });
    },
    async unsubscribe(userId, endpoint) {
      await deps.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    },
    devices: (userId) => deps.prisma.pushSubscription.count({ where: activeDevices(userId) }),
    sendToUser: deliver,
    async presence(userId, sessionId, key, visible) {
      await deps.prisma.pushSubscription.updateMany({
        where: { userId, sessionId },
        data: { visibleThread: visible ? key : null, visibleAt: visible ? new Date(now()) : null },
      });
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await running;
    },
  };
}
