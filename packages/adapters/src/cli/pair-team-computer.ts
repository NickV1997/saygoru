import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  claimSignature,
  confirmationProof,
  pairingPath,
  pairingPort,
  tailnetIPv4,
  tailnetStatus,
} from "../tailnet-pairing.js";

export async function pairTeamComputer(
  file: string,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
) {
  const print = (line: string) => output.write(`${line}\n`);
  if (!["linux", "darwin"].includes(process.platform))
    throw new Error("Use a Linux or macOS computer.");
  const status = await tailnetStatus();
  const ip = status.Self.TailscaleIPs?.find(tailnetIPv4);
  if (!ip) throw new Error("This computer needs a Tailscale IPv4 address.");
  const pending = `${file}.pending`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const existing = await lstat(file).catch(missing);
  if (existing)
    throw new Error(
      "An enrollment file already exists. Start its worker with ./install.sh --team-computer.",
    );
  const info = await lstat(pending).catch(missing);
  if (
    info &&
    (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid?.() || info.size > 1024)
  )
    throw new Error("The pending enrollment must be a private file owned by this user.");
  const credential = info
    ? z
        .object({ deviceId: z.uuid(), token: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(JSON.parse(await readFile(pending, "utf8")))
    : { deviceId: randomUUID(), token: randomBytes(32).toString("hex") };
  const offer = {
    service: "saygoru-pair-v1",
    deviceId: credential.deviceId,
    platform: process.platform,
  };
  const requested = new Set<string>();
  const approvalFile = `${pending}.approval`;
  const saved = info ? await readFile(approvalFile, "utf8").catch(missing) : null;
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  let approval = saved
    ? z.object({ proof: digest, signature: digest }).parse(JSON.parse(saved))
    : null;
  const tokenHash = createHash("sha256").update(credential.token).digest("hex");
  const terminal = createInterface({ input, output });
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res
        .writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify(body));
    };
    if (req.method !== "GET" || req.headers.origin || !tailnetIPv4(req.socket.remoteAddress ?? ""))
      return reply(403, {});
    if (req.url === pairingPath) return reply(200, offer);
    const auth = req.headers.authorization ?? "";
    if (
      !approval &&
      req.url === `${pairingPath}/claim` &&
      /^Bearer [0-9a-f]{64}$/.test(auth) &&
      requested.size < 64
    )
      requested.add(auth.slice(7));
    const expected = `Bearer ${approval?.proof}`;
    if (
      !approval ||
      Buffer.byteLength(auth) !== expected.length ||
      !timingSafeEqual(Buffer.from(auth), Buffer.from(expected))
    )
      return reply(403, {});
    if (req.url === `${pairingPath}/claim`)
      return reply(200, {
        ...offer,
        tokenHash,
        signature: approval.signature,
      });
    if (req.url !== `${pairingPath}/done`) return reply(404, {});
    try {
      // Exclusive publication preserves any enrollment created while the wizard was running.
      await link(pending, file);
      await unlink(pending);
      await unlink(approvalFile);
      reply(200, { paired: true });
      print("Paired. Enrollment saved on this laptop.");
      server.close();
    } catch {
      reply(409, { error: "Could not save enrollment" });
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  const closed = new Promise<void>((ok) => server.once("close", ok));
  const cancel = new AbortController();
  const expiry = setTimeout(
    () => cancel.abort(new Error("Pairing expired. Run ./install.sh --pair to try again.")),
    600_000,
  );
  expiry.unref();
  const onClose = () => cancel.abort(new Error("Pairing terminal closed."));
  terminal.once("close", onClose);
  try {
    await new Promise<void>((ok, fail) => server.once("error", fail).listen(pairingPort, ip, ok));

    if (!info) await writeFile(pending, JSON.stringify(credential), { mode: 0o600, flag: "wx" });
    print(
      `In your workspace Wizard chat, say "Connect my ${status.Self.HostName} laptop". This computer is discoverable for ten minutes.`,
    );
    while (!approval) {
      const code = (
        await terminal.question("Enter the confirmation code shown by your Wizard: ", {
          signal: cancel.signal,
        })
      )
        .trim()
        .toLowerCase();
      const candidate = confirmationProof(code);
      if (/^[0-9a-f]{12}$/.test(code) && requested.has(candidate)) {
        const accepted = {
          proof: candidate,
          signature: claimSignature(code, credential.deviceId, tokenHash),
        };
        await writeFile(approvalFile, JSON.stringify(accepted), { flag: "wx", mode: 0o600 });
        approval = accepted;
      } else print("That code doesn't match a waiting Wizard. Check the code and try again.");
    }
    print('Tell the Wizard "finish pairing".');
    await new Promise<void>((ok, fail) => {
      cancel.signal.throwIfAborted();
      cancel.signal.addEventListener("abort", () => fail(cancel.signal.reason), { once: true });
      void closed.then(ok);
    });
  } finally {
    clearTimeout(expiry);
    terminal.removeListener("close", onClose);
    terminal.close();
    server.close();
    server.closeAllConnections();
  }
}

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT") throw error;
  return null;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  pairTeamComputer(resolve(process.env.SAYGORU_TEAM_ENROLLMENT!)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Pairing failed."}\n`);
    process.exitCode = 1;
  });
