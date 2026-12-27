// Both files belong to one authenticated snapshot. Plaintext is only written to
// private staging directories and must never be used before final authentication.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { appendFile, open, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseEnv } from "node:util";

const [, , action, source, destination] = process.argv;
if (!["seal", "open"].includes(action) || !source || (action === "open" && !destination))
  throw new Error("Expected seal <stage> or open <snapshot> <private stage>");
const secret =
  process.env.ENCRYPTION_KEY ??
  parseEnv(readFileSync(new URL("../.env", import.meta.url), "utf8")).ENCRYPTION_KEY;
if (!secret || !/^[0-9a-f]{64}$/i.test(secret))
  throw new Error("Local backups require the original 64-hex ENCRYPTION_KEY.");
const key = hkdfSync(
  "sha256",
  Buffer.from(secret, "hex"),
  Buffer.alloc(0),
  "saygoru/backup/v1",
  32,
);
let snapshot = action === "seal" ? randomBytes(16) : undefined;
for (const name of ["saygoru.sql", "homes.tgz"]) {
  const encrypted = join(source, `${name}.enc`);
  if (action === "seal") {
    const plaintext = join(source, name);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.concat([snapshot, Buffer.from(name)]));
    await writeFile(encrypted, Buffer.concat([snapshot, nonce]), { flag: "wx", mode: 0o600 });
    await pipeline(
      createReadStream(plaintext),
      cipher,
      createWriteStream(encrypted, { flags: "a" }),
    );
    await appendFile(encrypted, cipher.getAuthTag());
    await unlink(plaintext);
  } else {
    const size = (await stat(encrypted)).size;
    if (size < 44) throw new Error("Incomplete encrypted snapshot");
    const file = await open(encrypted, "r");
    const header = Buffer.alloc(28),
      tag = Buffer.alloc(16);
    try {
      await file.read(header, 0, 28, 0);
      await file.read(tag, 0, 16, size - 16);
    } finally {
      await file.close();
    }
    snapshot ??= header.subarray(0, 16);
    if (!snapshot.equals(header.subarray(0, 16))) throw new Error("Mismatched snapshot files");
    const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(16));
    decipher.setAAD(Buffer.concat([snapshot, Buffer.from(name)]));
    decipher.setAuthTag(tag);
    await pipeline(
      createReadStream(encrypted, { start: 28, end: size - 17 }),
      decipher,
      createWriteStream(join(destination, name), { flags: "wx", mode: 0o600 }),
    );
  }
}
