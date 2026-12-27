import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { get } from "node:http";
import { isIPv4 } from "node:net";
import { promisify } from "node:util";
import { type PrismaClient, recordSecurityEvent, runAsSystem } from "@saygoru/db";
import { z } from "zod";

export const pairingPort = 41783;
export const pairingPath = "/saygoru/pair/v1";
export const offerSchema = z.object({
  service: z.literal("saygoru-pair-v1"),
  deviceId: z.uuid(),
  platform: z.enum(["linux", "darwin"]),
});
export function tailnetIPv4(ip: string) {
  const [first, second] = ip.split(".").map(Number);
  return isIPv4(ip) && first === 100 && second! >= 64 && second! <= 127;
}
const node = z.object({
  ID: z.string().min(1),
  HostName: z.string(),
  TailscaleIPs: z.array(z.string()).nullish(),
  Online: z.boolean().optional(),
  UserID: z
    .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
    .transform(String)
    .optional(),
  Tags: z.array(z.string()).nullish(),
  ShareeNode: z.boolean().optional(),
});
const statusSchema = z.object({
  BackendState: z.literal("Running"),
  Self: node,
  Peer: z.record(z.string(), node).nullish(),
});
export async function tailnetStatus() {
  try {
    const { stdout } = await promisify(execFile)("tailscale", ["status", "--json"], {
      timeout: 4000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return statusSchema.parse(JSON.parse(stdout));
  } catch {
    throw new Error(
      "Start Tailscale and sign in on this computer. Its Saygoru worker needs access to the tailscale CLI.",
    );
  }
}

export function confirmationProof(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

// A peer sees the challenge hash before the owner enters the code. Require a separate
// proof of the typed code before enrolling it or releasing any account access.
export function claimSignature(code: string, deviceId: string, tokenHash: string) {
  return createHmac("sha256", code)
    .update(JSON.stringify(["saygoru-device-claim", deviceId, tokenHash]))
    .digest("hex");
}

// Only the fixed pairing service on literal addresses from the local tailscaled is contacted.
// node:http does not follow redirects. Cap both the total time and the response size.
export function requestPeer(ip: string, suffix = "", proof?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = get(
      {
        hostname: ip,
        port: pairingPort,
        path: pairingPath + suffix,
        agent: false,
        signal: AbortSignal.timeout(1700),
        headers: proof ? { authorization: `Bearer ${proof}` } : {},
      },
      (res) => {
        let body = "";
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2048) req.destroy(new Error("Invalid pairing response"));
          else body += chunk.toString("utf8");
        });
        res.on("end", () => {
          try {
            resolve(res.statusCode === 200 ? JSON.parse(body) : null);
          } catch {
            reject(new Error("Invalid pairing response"));
          }
        });
      },
    );
    req.on("error", reject);
  });
}

export async function pairFromWizard(
  prisma: PrismaClient,
  userId: string,
  selected?: string,
  network = { status: tailnetStatus, request: requestPeer },
) {
  const owner = process.env.SAYGORU_LOCAL_TEAM_OWNER_ID;
  if (owner ? owner !== userId : !(await soleAccount(prisma, userId)))
    return { error: "Tailnet pairing is available to the configured workspace computer owner." };
  const key = process.env.ENCRYPTION_KEY;
  if (!key) return { error: "Configure ENCRYPTION_KEY on the coordinator worker to use pairing." };
  const status = await network.status();
  const peers = Object.values(status.Peer ?? {}).filter(
    (peer) => peer.Online && peer.ID !== status.Self.ID,
  );
  const computers: { peerId: string; name: string; deviceId: string }[] = [];
  const selectedPeer = selected && peers.find((peer) => peer.ID === selected);
  if (selected && !selectedPeer) return { error: "That laptop is offline or no longer visible." };
  const candidates = selectedPeer ? [selectedPeer] : peers;
  // Keep a busy tailnet from opening all connections at once.
  for (let start = 0; start < candidates.length; start += 16) {
    await Promise.all(
      candidates.slice(start, start + 16).map(async (peer) => {
        const ip = peer.TailscaleIPs?.find(tailnetIPv4);
        if (!ip) return;
        const offer = offerSchema.safeParse(await network.request(ip).catch(() => null));
        if (offer.success)
          computers.push({ peerId: peer.ID, name: peer.HostName, deviceId: offer.data.deviceId });
      }),
    );
  }
  if (!selectedPeer) return { computers: computers.sort((a, b) => a.name.localeCompare(b.name)) };
  const offer = computers[0];
  if (!offer) return { error: "Start ./install.sh --pair on that laptop and try again." };
  const ip = selectedPeer.TailscaleIPs!.find(tailnetIPv4)!;
  const code = createHmac("sha256", key)
    .update(JSON.stringify(["saygoru-tailnet-v1", userId, selectedPeer.ID, offer.deviceId]))
    .digest("hex")
    .slice(0, 12);
  const proof = confirmationProof(code);
  const response = await network.request(ip, "/claim", proof);
  if (!response)
    return {
      name: offer.name,
      confirmationCode: code,
      instruction: "Enter this code in the waiting laptop terminal, then tell Wizard to finish.",
    };
  const claim = offerSchema
    .extend({
      tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
      signature: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .parse(response);
  if (claim.deviceId !== offer.deviceId)
    return { error: "Pairing restarted. Discover this laptop again." };
  if (claim.signature !== claimSignature(code, claim.deviceId, claim.tokenHash))
    return { error: "This computer did not confirm the code. Restart pairing and try again." };
  const name = offer.name.replace(/[^a-zA-Z0-9_. -]/g, "").slice(0, 80) || "Team computer";
  const device = await runAsSystem("enroll confirmed Wizard computer", () =>
    prisma.userDevice.upsert({
      where: { id: claim.deviceId },
      update: {},
      create: {
        id: claim.deviceId,
        runHost: true,
        userId,
        name,
        platform: claim.platform,
        tokenHash: claim.tokenHash,
      },
    }),
  );
  if (
    device.userId !== userId ||
    device.tokenHash !== claim.tokenHash ||
    device.revokedAt ||
    !device.runHost
  )
    return { error: "This enrollment already belongs to another pairing or was removed." };
  await recordSecurityEvent({
    type: "device.paired",
    userId,
    metadata: { deviceId: device.id, platform: device.platform, method: "tailnet" },
  });
  const saved = await network.request(ip, "/done", proof).catch(() => null);
  if (!z.object({ paired: z.literal(true) }).safeParse(saved).success)
    return {
      error:
        "Registered in the workspace. Check whether the laptop saved its enrollment. If its pairing terminal is still waiting, tell Wizard to finish again.",
    };
  return {
    paired: true,
    name: device.name,
    deviceId: device.id,
    instruction: "Check the worker's online status in Computers before assigning work.",
  };
}

async function soleAccount(prisma: PrismaClient, userId: string) {
  const users = await runAsSystem(
    "check single-account workspace for local computer discovery",
    () => prisma.user.findMany({ take: 2, select: { id: true } }),
  );
  return users.length === 1 && users[0]?.id === userId;
}
