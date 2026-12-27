import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { PushMessage } from "./push/messages.js";

const MAX_TITLE = 80;
const MAX_BODY = 300;

/**
 * The key the health watcher (scripts/health-watch.mjs) uses to reach this route. It is
 * derived from the auth secret, so anyone who can read .env can send one, and nobody else.
 */
export function operatorAlertToken(authSecret: string): string {
  return createHmac("sha256", authSecret).update("saygoru operator alert").digest("hex");
}

/**
 * Lets the health watcher tell the server's owners that something is wrong (or fixed), as a
 * notification on their phones. The watcher runs outside the app, so it cannot send push itself.
 */
export function operatorAlertRoutes(deps: {
  token: string;
  /** Users who own a Space: on a personal server, the person running it. */
  owners: () => Promise<string[]>;
  send: (userId: string, message: PushMessage) => Promise<number>;
}) {
  const expected = Buffer.from(`Bearer ${deps.token}`);
  const app = new Hono();
  app.post("/internal/alert", async (c) => {
    const given = Buffer.from(c.req.header("authorization") ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const input = (await c.req.json().catch(() => null)) as { title?: unknown; body?: unknown };
    const title = typeof input?.title === "string" ? input.title.trim().slice(0, MAX_TITLE) : "";
    const body = typeof input?.body === "string" ? input.body.trim().slice(0, MAX_BODY) : "";
    if (!title) return c.json({ error: "title is required" }, 400);
    const message: PushMessage = { kind: "problem", title, body, tag: "saygoru-health", url: "/" };
    let sent = 0;
    for (const userId of await deps.owners()) sent += await deps.send(userId, message);
    return c.json({ sent });
  });
  return app;
}
