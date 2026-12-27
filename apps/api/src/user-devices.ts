import type { UserDeviceHub, UserDevices } from "@saygoru/adapters";
import {
  createUserDeviceToken,
  hashUserDeviceToken,
  serverComputer,
  USER_DEVICE_DISCONNECT_PATH,
  USER_DEVICE_FORWARD_PATH,
  userDeviceForwardBody,
  validUserDeviceForwardSecret,
} from "@saygoru/adapters";
import type { UserDeviceList, UserDevicePairResponse } from "@saygoru/contracts";
import {
  USER_DEVICE_CONNECT_PATH,
  USER_DEVICE_PAIR_PATH,
  USER_DEVICE_PATH,
  userDevicePairRequest,
} from "@saygoru/contracts";
import type { PrismaClient } from "@saygoru/db";
import { recordSecurityEvent, runAsSystem } from "@saygoru/db";
import type { Hono } from "hono";
import { readBoundedBody } from "./http-body.js";

export { serverComputer };

const FORWARD_BODY_MAX_BYTES = 13 * 1024 * 1024;

export interface UserDeviceRouteDeps {
  prisma: PrismaClient;
  hub: UserDeviceHub;
  devices: UserDevices;
  forwardSecret: string;
  sessionUserId: (request: Request) => Promise<string | null>;
  trustedOrigin: (origin: string) => boolean;
}

/** The device socket itself is upgraded by the hub before Hono sees it. */
export function mountUserDeviceRoutes(app: Hono, deps: UserDeviceRouteDeps) {
  const { prisma } = deps;
  app.use(`${USER_DEVICE_PATH}/*`, async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });

  app.post(USER_DEVICE_PAIR_PATH, async (c) => {
    // The desktop main process sends no Origin. A JSON content type forces a CORS preflight,
    // so a cross-site page cannot pair with the user's cookie either way.
    const origin = c.req.header("origin");
    if (origin && !deps.trustedOrigin(origin)) return c.json({ error: "Forbidden" }, 403);
    if (!c.req.header("content-type")?.startsWith("application/json"))
      return c.json({ error: "Expected JSON" }, 415);
    const userId = await deps.sessionUserId(c.req.raw);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, 4096);
    if (body === null) return c.json({ error: "Request too large" }, 413);
    const input = userDevicePairRequest.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid device" }, 400);
    const token = createUserDeviceToken();
    if (input.data.runHost && input.data.platform === "win32")
      return c.json({ error: "Team computers require Linux or macOS" }, 400);
    const device = await runAsSystem("pair a user device", () =>
      prisma.userDevice.create({
        data: {
          userId,
          name: input.data.name,
          platform: input.data.platform,
          runHost: input.data.runHost === true,
          tokenHash: hashUserDeviceToken(token),
        },
        select: { id: true },
      }),
    );
    await recordSecurityEvent({
      type: "device.paired",
      userId,
      metadata: { deviceId: device.id, platform: input.data.platform },
    });
    return c.json({ deviceId: device.id, token } satisfies UserDevicePairResponse, 201);
  });

  app.get(USER_DEVICE_PATH, async (c) => {
    const userId = await deps.sessionUserId(c.req.raw);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const paged = c.req.query("page") === "1";
    const after = c.req.query("after") ?? "";
    if (after.length > 256) return c.json({ error: "Invalid cursor" }, 400);
    const devices = await deps.devices.list(userId, paged ? { after, limit: 101 } : undefined);
    const more = paged && devices.length > 100;
    return c.json({
      server: serverComputer(userId),
      devices: more ? devices.slice(0, 100) : devices,
      ...(more && { next: devices[99]!.deviceId }),
    } satisfies UserDeviceList);
  });

  app.get(`${USER_DEVICE_PATH}/history`, async (c) => {
    const userId =
      (await deps.sessionUserId(c.req.raw)) ??
      (await deps.hub.authenticate(c.req.header("authorization")))?.userId;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const after = c.req.query("after") ?? "0";
    if (!/^(0|[1-9][0-9]{0,17})$/.test(after)) return c.json({ error: "Invalid cursor" }, 400);
    const rows = await runAsSystem("read one account's team history", () =>
      prisma.teamHistory.findMany({
        where: { userId, seq: { gt: BigInt(after) } },
        orderBy: { seq: "asc" },
        take: 128,
      }),
    );
    return c.json({
      userId,
      blocks: rows.map(({ seq, previous, body, hash }) => ({
        seq: String(seq),
        previous,
        body,
        hash,
      })),
    });
  });

  app.get(USER_DEVICE_CONNECT_PATH, (c) => c.json({ error: "Upgrade required" }, 426));

  const revoke = async (deviceId: string, userId: string, by: "owner" | "device") => {
    const { count } = await runAsSystem("revoke a user device", () =>
      prisma.userDevice.updateMany({
        where: { id: deviceId, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
    if (!count) return false;
    await recordSecurityEvent({ type: "device.revoked", userId, metadata: { deviceId, by } });
    await deps.devices.disconnect(deviceId);
    return true;
  };

  // Registered before `:deviceId` so "self" is never read as an id.
  app.delete(`${USER_DEVICE_PATH}/self`, async (c) => {
    const device = await deps.hub.authenticate(c.req.header("authorization"));
    if (!device) return c.json({ error: "Unauthorized" }, 401);
    await revoke(device.id, device.userId, "device");
    return c.body(null, 204);
  });

  app.delete(`${USER_DEVICE_PATH}/:deviceId`, async (c) => {
    const userId = await deps.sessionUserId(c.req.raw);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const revoked = await revoke(c.req.param("deviceId"), userId, "owner");
    return revoked ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
  });

  app.post(USER_DEVICE_FORWARD_PATH, async (c) => {
    if (!validUserDeviceForwardSecret(deps.forwardSecret, c.req.header("authorization")))
      return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, FORWARD_BODY_MAX_BYTES);
    if (body === null) return c.json({ error: "Request too large" }, 413);
    const input = userDeviceForwardBody.safeParse(parseJson(body));
    if (!input.success) return c.json({ error: "Invalid request" }, 400);
    const { request, ...route } = input.data;
    return deps.hub.stream(route, request, c.req.raw.signal);
  });

  app.post(USER_DEVICE_DISCONNECT_PATH, async (c) => {
    if (!validUserDeviceForwardSecret(deps.forwardSecret, c.req.header("authorization")))
      return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBody(c.req.raw, 1024);
    const deviceId = (parseJson(body ?? "") as { deviceId?: unknown } | undefined)?.deviceId;
    if (typeof deviceId !== "string") return c.json({ error: "Invalid request" }, 400);
    deps.hub.disconnect(deviceId);
    return c.body(null, 204);
  });
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
