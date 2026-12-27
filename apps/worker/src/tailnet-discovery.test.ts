import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { syncFromWizard, syncPath } from "@saygoru/adapters/tailnet-sync";
import type { PrismaClient } from "@saygoru/db";
import { expect, it, vi } from "vitest";
import { startTailnetDiscovery } from "./tailnet-discovery.js";

it("one Wizard request links two personal installations and a member verifies the coordinator history", async () => {
  vi.stubEnv("SAYGORU_LOCAL_TEAM_OWNER_ID", "");
  vi.stubEnv("ENCRYPTION_KEY", "f".repeat(64));
  const nodes = ["first", "second", "third", "other"].map((ID, index) => ({
    ID,
    HostName: ID,
    UserID: index === 3 ? "2" : "1",
    Online: true,
    TailscaleIPs: [`127.0.1.${index + 1}`],
  }));
  const port = 41786;
  function network(i: number) {
    const self = nodes[i]!;
    return {
      status: async () => ({
        BackendState: "Running" as const,
        Self: self,
        Peer: Object.fromEntries(nodes.map((n) => [n.ID, n])),
      }),
      request: (
        ip: string,
        path: string,
        headers: Record<string, string> = {},
        method = "GET",
      ): Promise<unknown> =>
        new Promise((ok, fail) => {
          const req = request(
            {
              hostname: ip,
              localAddress: self.TailscaleIPs[0],
              port,
              path: syncPath + path,
              headers,
              method,
            },
            (res) => {
              let data = "";
              res.on("data", (c) => {
                data += c;
              });
              res.on("end", () => ok(res.statusCode === 200 ? JSON.parse(data) : null));
            },
          );
          req.on("error", fail);
          req.end();
        }),
      port,
      validIP: (ip: string) => nodes.some((n) => n.TailscaleIPs.includes(ip)),
    };
  }
  const devices = new Map<string, { id: string; tokenHash: string; revokedAt?: Date }>();
  const body = JSON.stringify([1, "user0", "1", "bots", "INSERT", "bot"]);
  const previous = "0".repeat(64);
  const block = {
    seq: 1n,
    body,
    previous,
    hash: createHash("sha256")
      .update(previous + body)
      .digest("hex"),
  };
  const db = (i: number) =>
    ({
      user: { findMany: async () => [{ id: `user${i}`, email: "same@example.com" }] },
      userDevice: {
        upsert: async ({ create }: { create: { id: string; tokenHash: string } }) => {
          if (!devices.has(create.id)) devices.set(create.id, create);
          return devices.get(create.id);
        },
        findFirst: async ({ where }: { where: { tokenHash: string } }) =>
          [...devices.values()].find((d) => d.tokenHash === where.tokenHash && !d.revokedAt),
      },
      teamHistory: { findMany: async () => [block] },
    }) as unknown as PrismaClient;
  const root = await mkdtemp(join(tmpdir(), "saygoru-bulk-"));
  const errors: unknown[] = [];
  const dir = (i: number) => join(root, String(i));
  const start = (i: number) =>
    startTailnetDiscovery(db(i), (e) => errors.push(e), dir(i), network(i));
  const stops = nodes.map((_, i) => start(i));
  try {
    const net = network(0);
    const sync = (link: boolean) => syncFromWizard(db(0), "user0", link, undefined, dir(0), net);
    await vi.waitFor(async () => expect((await sync(false)).computers).toHaveLength(2));
    const account = createHash("sha256").update("same@example.com").digest("hex");
    expect(
      await net.request(
        nodes[1]!.TailscaleIPs[0]!,
        "/join",
        {
          "x-saygoru-account": account,
          "x-saygoru-user": "user0",
          "x-saygoru-ticket": Date.now() + "." + "0".repeat(64),
        },
        "POST",
      ),
    ).toBeNull();
    await expect(readFile(join(dir(1), "tailnet-workspace.json"))).rejects.toHaveProperty(
      "code",
      "ENOENT",
    );
    expect(devices.size).toBe(0);
    for (let i = 0; i < 2; i++)
      expect((await sync(true)).computers?.map((p) => p.state)).toEqual(["linked", "linked"]);
    expect(devices.size).toBe(2);
    await expect(readFile(join(dir(3), "computer.json"))).rejects.toHaveProperty("code", "ENOENT");
    // Restart the member. Its first automatic poll picks up the persisted role.
    await stops[1]!();
    stops[1] = start(1);
    const { deviceId } = JSON.parse(await readFile(join(dir(1), "computer.json"), "utf8"));
    await vi.waitFor(() => {
      const db = new DatabaseSync(join(dir(1), ".saygoru-history", deviceId, "history.sqlite"), {
        readOnly: true,
      });
      try {
        expect(db.prepare("select hash from blocks").get()?.hash).toBe(block.hash);
      } finally {
        db.close();
      }
    });
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(stops.map((s) => s()));
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
