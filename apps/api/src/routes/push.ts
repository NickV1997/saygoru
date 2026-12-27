import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./context.js";

export function pushRoutes({ authed, deps }: RouterContext) {
  const api = authed.push;
  const service = () => {
    if (!deps.push)
      throw new ORPCError("PRECONDITION_FAILED", { message: "Push is not set up on this server." });
    return deps.push;
  };
  return {
    push: {
      status: api.status.handler(async ({ context }) => ({
        publicKey: deps.push?.publicKey ?? null,
        devices: deps.push ? await deps.push.devices(context.actor.userId) : 0,
      })),
      subscribe: api.subscribe.handler(async ({ context, input }) => {
        if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
        await service().subscribe(context.actor.userId, context.sessionId, {
          endpoint: input.endpoint,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          userAgent: input.userAgent ?? "",
        });
        return { ok: true as const };
      }),
      unsubscribe: api.unsubscribe.handler(async ({ context, input }) => {
        await service().unsubscribe(context.actor.userId, input.endpoint);
        return { ok: true as const };
      }),
      test: api.test.handler(async ({ context }) => {
        const sent = await service().sendToUser(context.actor.userId, {
          kind: "test",
          title: "Saygoru Agent",
          body: "Notifications are on. Your agents can reach you now, even with the screen off.",
          tag: "push-test",
          url: "/app",
        });
        return { sent };
      }),
      presence: api.presence.handler(async ({ context, input }) => {
        if (context.sessionId)
          await deps.push?.presence(
            context.actor.userId,
            context.sessionId,
            input.threadKey,
            input.visible,
          );
        return { ok: true as const };
      }),
    },
  };
}
