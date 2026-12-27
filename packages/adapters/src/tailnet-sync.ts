import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { type PrismaClient, recordSecurityEvent, runAsSystem } from "@saygoru/db";
import { z } from "zod";
import { tailnetIPv4, tailnetStatus } from "./tailnet-pairing.js";

export const syncPort = 41784;
export const syncPath = "/saygoru/workspace/v1";
export const syncDirectory = () => join(homedir(), ".config", "saygoru");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
type Status = Awaited<ReturnType<typeof tailnetStatus>>;
export function personalPeers(status: Status) {
  const self = status.Self;
  if (!self.UserID || self.UserID === "0" || self.Tags?.length || self.ShareeNode) return [];
  return Object.values(status.Peer ?? {}).filter(
    (p) =>
      p.Online && p.ID !== self.ID && p.UserID === self.UserID && !p.Tags?.length && !p.ShareeNode,
  );
}
export async function workspaceOwner(prisma: PrismaClient) {
  const configured = process.env.SAYGORU_LOCAL_TEAM_OWNER_ID;
  const users = await runAsSystem("identify the local workspace owner for discovery", () =>
    prisma.user.findMany({
      where: configured ? { id: configured } : {},
      take: 2,
      select: { id: true, email: true },
    }),
  );
  if (users.length !== 1) return null;
  return { id: users[0]!.id, account: digest(users[0]!.email.trim().toLowerCase()) };
}
// The receiving laptop calls the coordinator back over Tailscale. Only a Wizard request
// for this specific peer can authorize that callback, even on a shared host.
function ticketFor(key: string, userId: string, source: string, target: string, at: number) {
  const mac = createHmac("sha256", key)
    .update(JSON.stringify(["saygoru-sync-v1", userId, source, target, at]))
    .digest("hex");
  return `${at}.${mac}`;
}
export function verifiesSyncTicket(
  key: string,
  userId: string,
  source: string,
  target: string,
  ticket: string,
) {
  if (!/^\d{13}\.[a-f0-9]{64}$/.test(ticket)) return false;
  const at = Number(ticket.split(".")[0]);
  if (at > Date.now() || Date.now() - at > 60_000) return false;
  return timingSafeEqual(
    Buffer.from(ticket),
    Buffer.from(ticketFor(key, userId, source, target, at)),
  );
}
const roleSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("coordinator"),
    account: z.string(),
    node: z.string(),
    userId: z.string(),
  }),
  z.object({
    role: z.literal("member"),
    account: z.string(),
    node: z.string(),
    userId: z.string(),
    deviceId: z.uuid(),
    token: z.string().regex(/^[0-9a-f]{64}$/),
  }),
]);
export type WorkspaceRole = z.infer<typeof roleSchema>;
export async function readRole(dir: string) {
  try {
    return roleSchema.parse(
      JSON.parse(await readFile(join(dir, "tailnet-workspace.json"), "utf8")),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
export async function reserveRole(dir: string, role: WorkspaceRole) {
  await mkdir(dir, { mode: 0o700, recursive: true });
  const tmp = join(dir, `${randomUUID()}.tmp`);
  await writeFile(tmp, JSON.stringify(role), { mode: 0o600, flag: "wx" });
  try {
    await link(tmp, join(dir, "tailnet-workspace.json"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    await unlink(tmp);
  }
  return (await readRole(dir))!;
}

export async function syncRequest(
  ip: string,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<unknown> {
  if (!tailnetIPv4(ip)) throw new Error("Expected Tailscale IPv4 address.");
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: ip,
        port: syncPort,
        path: syncPath + path,
        method,
        headers,
        agent: false,
        signal: AbortSignal.timeout(4000),
      },
      (res) => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024) req.destroy(new Error("Oversized sync response"));
          else chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            resolve(
              res.statusCode === 200 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null,
            );
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}
export const memberClaim = z.object({
  deviceId: z.uuid(),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  platform: z.enum(["linux", "darwin"]),
});
export function memberRole(account: string, node: string, userId: string): WorkspaceRole {
  return {
    role: "member",
    account,
    node,
    userId,
    deviceId: randomUUID(),
    token: randomBytes(32).toString("hex"),
  };
}
export async function syncFromWizard(
  prisma: PrismaClient,
  userId: string,
  joinPeers: boolean,
  selected?: string,
  dir = syncDirectory(),
  network = { status: tailnetStatus, request: syncRequest, validIP: tailnetIPv4 },
) {
  const owner = await workspaceOwner(prisma);
  if (!owner || owner.id !== userId)
    return { error: "Only the local workspace owner can sync computers." };
  if (process.env.SAYGORU_TAILNET_DISCOVERY === "0")
    return { error: "Tailnet discovery is disabled on this installation." };
  const key = process.env.ENCRYPTION_KEY;
  if (joinPeers && !key)
    return { error: "This workspace needs its configured encryption key to authorize sync." };
  const status = await network.status();
  const local = await readRole(dir);
  if (
    local &&
    (local.role !== "coordinator" ||
      local.account !== owner.account ||
      local.userId !== owner.id ||
      local.node !== status.Self.ID)
  )
    return { error: "Open Wizard on the original workspace computer to add more laptops." };
  const peers = personalPeers(status).filter((p) => !selected || p.ID === selected);
  const results: { name: string; peerId: string; state: string }[] = [];
  const headers = {
    "x-saygoru-account": owner.account,
    "x-saygoru-user": encodeURIComponent(userId),
  };
  for (let i = 0; i < peers.length; i += 16)
    await Promise.all(
      peers.slice(i, i + 16).map(async (peer) => {
        const ip = peer.TailscaleIPs?.find(network.validIP);
        if (!ip) return;
        const seen = await network.request(ip, "", headers).catch(() => null);
        if (!z.object({ service: z.literal("saygoru-workspace-v1") }).safeParse(seen).success)
          return;
        const result = { name: peer.HostName, peerId: peer.ID, state: "available" };
        results.push(result);
        if (!joinPeers) return;
        try {
          const role = await reserveRole(dir, {
            role: "coordinator",
            account: owner.account,
            node: status.Self.ID,
            userId,
          });
          if (
            role.role !== "coordinator" ||
            role.node !== status.Self.ID ||
            role.account !== owner.account ||
            role.userId !== userId
          ) {
            result.state = "workspace changed";
            return;
          }
          const raw = await network.request(
            ip,
            "/join",
            {
              ...headers,
              "x-saygoru-ticket": ticketFor(key!, userId, status.Self.ID, peer.ID, Date.now()),
            },
            "POST",
          );
          const claim = memberClaim.safeParse(raw);
          if (!claim.success) {
            result.state = "already assigned or unavailable";
            return;
          }
          const { deviceId: id, tokenHash, platform } = claim.data;
          const device = await runAsSystem("register a personal tailnet computer", () =>
            prisma.userDevice.upsert({
              where: { id },
              update: {},
              create: {
                id,
                userId,
                platform,
                tokenHash,
                runHost: true,
                name: peer.HostName.slice(0, 80) || "Team computer",
              },
            }),
          );
          if (
            device.revokedAt ||
            device.userId !== userId ||
            device.tokenHash !== tokenHash ||
            !device.runHost
          ) {
            result.state = "enrollment unavailable";
            return;
          }
          await recordSecurityEvent({
            type: "device.paired",
            userId,
            metadata: { deviceId: id, method: "tailnet-owner" },
          });
          result.state = "linked";
        } catch {
          result.state = "could not link";
        }
      }),
    );
  return { computers: results.sort((a, b) => a.name.localeCompare(b.name)) };
}

export const historyPage = z
  .array(
    z.object({
      seq: z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(BigInt),
      previous: z.string(),
      body: z.string(),
      hash: z.string(),
    }),
  )
  .max(256);
