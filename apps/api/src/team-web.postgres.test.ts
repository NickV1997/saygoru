import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createApp } from "./app.js";

it.skipIf(!process.env.VERIFY_DATABASE)(
  "shares account data and device history across independent laptop web sessions",
  async () => {
    const a = "https://lenovo-a.example.test";
    const b = "https://lenovo-b.example.test";
    const dataDir = await mkdtemp(path.join(tmpdir(), "team-web-"));
    const app = await createApp({
      dataDir,
      webOrigin: a,
      authUrl: a,
      apiUrl: a,
      teamWebOrigins: [b],
      agentRuntime: "scripted",
      sandboxProvider: "fake",
      wakeupDriver: "memory",
      userDevicesEnabled: true,
      signupsEnabled: "true",
      signupAllowlist: "",
      push: null,
    });
    const password = "test-only-team-password";
    const email = `team-${randomUUID()}@example.test`;
    async function login(origin: string, signup: boolean, address = email) {
      const response = await app.app.request(
        origin + "/api/auth/sign-" + (signup ? "up" : "in") + "/email",
        {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ name: "Laptop owner", email: address, password }),
        },
      );
      expect(response.status).toBe(200);
      const cookie = response.headers
        .getSetCookie()
        .map((item) => item.split(";")[0])
        .join("; ");
      expect(cookie).toContain("session_token=");
      return cookie;
    }
    async function get(origin: string, cookie: string, endpoint: string) {
      const response = await app.app.request(origin + endpoint, { headers: { origin, cookie } });
      expect(response.status).toBe(200);
      return response.json();
    }
    try {
      const sessionA = await login(a, true);
      const sessionB = await login(b, false);
      const other = await login(b, true, `other-${randomUUID()}@example.test`);
      const pair = await app.app.request(b + "/api/devices/pair", {
        method: "POST",
        headers: { origin: b, cookie: sessionB, "content-type": "application/json" },
        body: JSON.stringify({ name: "Lenovo B", platform: "linux", runHost: true }),
      });
      expect(pair.status).toBe(201);
      const { deviceId } = await pair.json();
      expect((await get(a, sessionA, "/api/devices")).devices).toContainEqual(
        expect.objectContaining({ deviceId, runHost: true }),
      );
      expect((await get(b, other, "/api/devices")).devices).toHaveLength(0);
      async function bots(origin: string, cookie: string, action: string, input: object) {
        const res = await app.app.request(`${origin}/rpc/bots/${action}`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify({ json: input }),
        });
        expect(res.status).toBe(200);
        return (await res.json()).json;
      }
      const bot = await bots(a, sessionA, "create", {
        name: "Lenovo agent",
        title: "",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
      await bots(b, sessionB, "setUserDevice", { botId: bot.id, deviceId });
      expect(await bots(a, sessionA, "list", {})).toContainEqual(
        expect.objectContaining({ id: bot.id, userDeviceId: deviceId }),
      );
      expect(await bots(b, other, "list", {})).not.toContainEqual(
        expect.objectContaining({ id: bot.id }),
      );
      await app.awaitIdle?.();
      const historyA = await get(a, sessionA, "/api/devices/history");
      const historyB = await get(b, sessionB, "/api/devices/history");
      expect(historyB).toEqual(historyA);
      expect(
        historyA.blocks.some((entry: { body: string }) => JSON.parse(entry.body)[5] === deviceId),
      ).toBe(true);
      expect((await get(b, other, "/api/devices/history")).userId).not.toBe(historyA.userId);
    } finally {
      await app.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  60000,
);
