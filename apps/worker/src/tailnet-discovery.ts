import { link, mkdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { tailnetIPv4, tailnetStatus } from "@saygoru/adapters/tailnet-pairing";
import {
  digest,
  historyPage,
  memberRole,
  personalPeers,
  readRole,
  reserveRole,
  syncDirectory,
  syncPath,
  syncPort,
  syncRequest,
  verifiesSyncTicket,
  workspaceOwner,
} from "@saygoru/adapters/tailnet-sync";
import { type PrismaClient, runAsSystem } from "@saygoru/db";
import { openTeamHistory } from "./team-history.js";

export function startTailnetDiscovery(
  prisma: PrismaClient,
  report: (error: unknown) => void,
  dir = syncDirectory(),
  network = { status: tailnetStatus, request: syncRequest, port: syncPort, validIP: tailnetIPv4 },
) {
  let server: Server | undefined;
  let bound = "";
  let history: ReturnType<typeof openTeamHistory> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = new AbortController();
  async function bind(ip: string) {
    const next = createServer(async (req, res) => {
      const reply = (code: number, body: unknown) =>
        res
          .writeHead(code, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify(body));
      try {
        const remote = req.socket.remoteAddress;
        if (req.headers.origin || !remote || !network.validIP(remote)) return void reply(403, {});
        const status = await network.status();
        const caller = personalPeers(status).find((peer) => peer.TailscaleIPs?.includes(remote));
        if (!caller || !status.Self.TailscaleIPs?.includes(ip)) return void reply(403, {});
        const owner = await workspaceOwner(prisma);
        if (!owner || req.headers["x-saygoru-account"] !== owner.account)
          return void reply(403, {});
        if (req.method === "GET" && req.url === syncPath)
          return void reply(200, { service: "saygoru-workspace-v1" });
        const sourceId = decodeURIComponent(String(req.headers["x-saygoru-user"] ?? ""));
        if (!sourceId || sourceId.length > 256) return void reply(400, {});
        const ticket = req.headers["x-saygoru-ticket"];
        if (req.method === "GET" && req.url === `${syncPath}/confirm`) {
          const role = await readRole(dir);
          const key = process.env.ENCRYPTION_KEY;
          if (
            !key ||
            typeof ticket !== "string" ||
            role?.role !== "coordinator" ||
            role.node !== status.Self.ID ||
            role.userId !== owner.id ||
            role.account !== owner.account ||
            sourceId !== owner.id ||
            !verifiesSyncTicket(key, owner.id, status.Self.ID, caller.ID, ticket)
          )
            return void reply(403, {});
          return void reply(200, { confirmed: true });
        }
        if (req.method === "POST" && req.url === `${syncPath}/join`) {
          if (typeof ticket !== "string" || !/^\d{13}\.[a-f0-9]{64}$/.test(ticket))
            return void reply(403, {});
          const check = await network.request(remote, "/confirm", {
            "x-saygoru-ticket": ticket,
            "x-saygoru-account": owner.account,
            "x-saygoru-user": encodeURIComponent(sourceId),
          });
          if (
            !check ||
            typeof check !== "object" ||
            !("confirmed" in check) ||
            check.confirmed !== true
          )
            return void reply(403, {});
          const file = join(dir, "computer.json");
          let role = await readRole(dir);
          // Preserve manually paired computers and previously selected workspaces.
          if (!role) {
            try {
              await readFile(file);
              return void reply(409, {});
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            }
            role = await reserveRole(dir, memberRole(owner.account, caller.ID, sourceId));
          }
          if (
            role.role !== "member" ||
            role.node !== caller.ID ||
            role.account !== owner.account ||
            role.userId !== sourceId
          )
            return void reply(409, {});
          try {
            await link(join(dir, "tailnet-workspace.json"), file);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
            const credential = JSON.parse(await readFile(file, "utf8"));
            if (credential.deviceId !== role.deviceId || credential.token !== role.token)
              return void reply(409, {});
          }
          return void reply(200, {
            deviceId: role.deviceId,
            tokenHash: digest(role.token),
            platform: process.platform,
          });
        }
        const cursor = req.url?.slice(`${syncPath}/history/`.length);
        if (
          req.method !== "GET" ||
          !req.url?.startsWith(`${syncPath}/history/`) ||
          !cursor ||
          !/^[1-9]\d{0,17}$/.test(cursor)
        )
          return void reply(404, {});
        const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token || sourceId !== owner.id) return void reply(403, {});
        const page = await runAsSystem(
          "serve verified account history to an enrolled laptop",
          async () => {
            const device = await prisma.userDevice.findFirst({
              where: { userId: owner.id, tokenHash: digest(token), revokedAt: null, runHost: true },
            });
            if (!device) return null;
            return prisma.teamHistory.findMany({
              where: { userId: owner.id, seq: { gte: BigInt(cursor) } },
              orderBy: { seq: "asc" },
              take: 256,
              select: { seq: true, previous: true, body: true, hash: true },
            });
          },
        );
        if (!page) return void reply(403, {});
        reply(
          200,
          page.map((b) => ({ ...b, seq: String(b.seq) })),
        );
      } catch {
        if (!res.headersSent) reply(503, {});
        else res.destroy();
      }
    });
    next.headersTimeout = 5000;
    next.requestTimeout = 5000;
    await new Promise<void>((ok, fail) => next.once("error", fail).listen(network.port, ip, ok));
    server = next;
    bound = ip;
  }
  async function tick() {
    if (stop.signal.aborted) return;
    try {
      const status = await network.status().catch(() => null);
      const ip = status?.Self.TailscaleIPs?.find(network.validIP);
      if (bound !== ip && server) {
        server.close();
        server.closeAllConnections();
        server = undefined;
        bound = "";
      }
      if (!status || !ip || stop.signal.aborted) return;
      if (!server) await bind(ip);
      if (stop.signal.aborted) return;
      const role = await readRole(dir);
      if (role?.role !== "member") return;
      if ((await workspaceOwner(prisma))?.account !== role.account) return;
      const primary = personalPeers(status)
        .find((p) => p.ID === role.node)
        ?.TailscaleIPs?.find(network.validIP);
      if (!primary) return;
      if (!history) {
        const folder = join(dir, ".saygoru-history", role.deviceId);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        history = openTeamHistory(join(folder, "history.sqlite"), role.userId);
      }
      await history.syncPages(
        async (from) =>
          historyPage.parse(
            await network.request(primary, `/history/${from}`, {
              authorization: `Bearer ${role.token}`,
              "x-saygoru-account": role.account,
              "x-saygoru-user": encodeURIComponent(role.userId),
            }),
          ),
        stop.signal,
      );
    } catch (error) {
      if (!stop.signal.aborted) report(error);
    } finally {
      if (!stop.signal.aborted) {
        timer = setTimeout(run, 15000);
        timer.unref();
      }
    }
  }
  let pending: Promise<void>;
  function run() {
    pending = tick();
  }
  run();
  return async () => {
    stop.abort();
    clearTimeout(timer);
    await pending;
    server?.close();
    server?.closeAllConnections();
    history?.close();
  };
}
