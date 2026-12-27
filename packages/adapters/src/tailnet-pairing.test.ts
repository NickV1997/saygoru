import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { PrismaClient } from "@saygoru/db";
import { afterEach, expect, it, vi } from "vitest";
import { pairTeamComputer } from "./cli/pair-team-computer.js";
import { pairFromWizard, requestPeer } from "./tailnet-pairing.js";

// Exercise the real listener and client over loopback without touching the developer's tailnet.
vi.mock("./tailnet-pairing.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./tailnet-pairing.js")>();
  return {
    ...original,
    tailnetStatus: async () => ({ Self: { HostName: "lenovo-b", TailscaleIPs: ["127.0.0.1"] } }),
    tailnetIPv4: (ip: string) => ip === "127.0.0.1" || original.tailnetIPv4(ip),
  };
});
const self = { ID: "A", HostName: "lenovo-a", Online: true, TailscaleIPs: ["100.64.0.1"] };
const peer = { ID: "B", HostName: "lenovo-b", Online: true, TailscaleIPs: ["100.64.0.2"] };
const network = {
  status: async () => ({
    BackendState: "Running" as const,
    Self: self,
    Peer: {
      first: self,
      second: peer,
      asleep: { ...peer, ID: "C", Online: false },
      outside: { ...peer, ID: "D", TailscaleIPs: ["192.168.1.1"] },
    },
  }),
  request: vi.fn((ip: string, suffix?: string, proof?: string) => {
    expect(ip).toBe("100.64.0.2");
    return requestPeer("127.0.0.1", suffix, proof);
  }),
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("requires local confirmation, registers only the selected computer and saves its private enrollment", async () => {
  vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
  vi.stubEnv("SAYGORU_LOCAL_TEAM_OWNER_ID", "owner");
  const upsert = vi.fn(async ({ create }) => ({ ...create, revokedAt: null }));
  const prisma = { userDevice: { upsert } } as unknown as PrismaClient;
  const dir = await mkdtemp(join(tmpdir(), "saygoru-wizard-pair-"));
  const file = join(dir, "computer.json");
  const input = new PassThrough();
  const output = new PassThrough();
  let log = "";
  output.on("data", (data) => {
    log += data;
  });
  const running = pairTeamComputer(file, input, output);
  try {
    await vi.waitFor(() => expect(log).toContain("Enter the confirmation code"));
    expect(await pairFromWizard(prisma, "owner", undefined, network)).toMatchObject({
      computers: [{ peerId: "B", name: "lenovo-b" }],
    });
    const result = await pairFromWizard(prisma, "owner", "B", network);
    expect(result.confirmationCode).toMatch(/^[a-f0-9]{12}$/);
    expect(upsert).not.toHaveBeenCalled();
    input.write("wrong\n");
    await vi.waitFor(() => expect(log).toContain("doesn't match"));
    input.write(`${result.confirmationCode}\n`);
    await vi.waitFor(() => expect(log).toContain("finish pairing"));
    expect(await requestPeer("127.0.0.1", "/claim", "b".repeat(64))).toBeNull();
    expect(await pairFromWizard(prisma, "owner", "B", network)).toMatchObject({ paired: true });
    await running;
    const credential = JSON.parse(await readFile(file, "utf8"));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(upsert.mock.calls[0]![0].create).toMatchObject({
      id: credential.deviceId,
      userId: "owner",
      runHost: true,
      tokenHash: createHash("sha256").update(credential.token).digest("hex"),
    });
    expect(log).not.toContain(credential.token);
    await expect(pairTeamComputer(file, input, output)).rejects.toThrow("already exists");
  } finally {
    input.end();
    await running.catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

it("rejects other accounts before reading the tailnet", async () => {
  vi.stubEnv("SAYGORU_LOCAL_TEAM_OWNER_ID", "owner");
  const status = vi.fn();
  expect(
    await pairFromWizard({} as PrismaClient, "someone", undefined, { ...network, status }),
  ).toHaveProperty("error");
  expect(status).not.toHaveBeenCalled();
});

it("a peer that echoes the challenge without the locally entered code cannot enroll", async () => {
  vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
  vi.stubEnv("SAYGORU_LOCAL_TEAM_OWNER_ID", "owner");
  const offer = {
    service: "saygoru-pair-v1",
    deviceId: "2608a9e6-a7f5-40ed-9ee5-33fa24f408cf",
    platform: "linux",
  };
  const upsert = vi.fn();
  const result = await pairFromWizard(
    { userDevice: { upsert } } as unknown as PrismaClient,
    "owner",
    "B",
    {
      status: network.status,
      request: async (_ip, suffix, proof) =>
        suffix ? { ...offer, tokenHash: "a".repeat(64), signature: proof } : offer,
    },
  );
  expect(result.error).toContain("did not confirm");
  expect(upsert).not.toHaveBeenCalled();
});
