import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import webpush from "web-push";

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** Who push services contact about this sender: an https URL or a mailto: address. */
  subject: string;
}

const KEY_FILE = "push-vapid.json";

/**
 * The server's Web Push identity. VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY win; otherwise a
 * key pair is made once and kept in DATA_DIR, so push works with no setup. Changing the
 * keys invalidates every subscription, so the file is never rewritten once it exists.
 */
export async function loadVapidKeys(input: {
  dataDir: string;
  env: Readonly<Record<string, string | undefined>>;
  origins: readonly string[];
}): Promise<VapidKeys> {
  const subject = vapidSubject(input.env.PUSH_CONTACT, input.origins);
  const publicKey = input.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = input.env.VAPID_PRIVATE_KEY?.trim();
  if (publicKey && privateKey) return { publicKey, privateKey, subject };
  const file = join(input.dataDir, KEY_FILE);
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as Partial<VapidKeys>;
    if (saved.publicKey && saved.privateKey) {
      return { publicKey: saved.publicKey, privateKey: saved.privateKey, subject };
    }
  } catch {
    // Not made yet.
  }
  const fresh = webpush.generateVAPIDKeys();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(fresh, null, 2), { mode: 0o600, flag: "wx" }).catch(
    async (error: NodeJS.ErrnoException) => {
      // Another process made it first: use theirs.
      if (error.code !== "EEXIST") throw error;
    },
  );
  await chmod(file, 0o600).catch(() => undefined);
  const saved = JSON.parse(await readFile(file, "utf8")) as VapidKeys;
  return { publicKey: saved.publicKey, privateKey: saved.privateKey, subject };
}

/** Apple rejects a subject that is not https: or mailto:, so a local http origin is skipped. */
export function vapidSubject(contact: string | undefined, origins: readonly string[]): string {
  const explicit = contact?.trim();
  if (explicit && /^(https:|mailto:)/.test(explicit)) return explicit;
  const https = origins.find((origin) => origin.startsWith("https://"));
  return https ?? "mailto:push@localhost.invalid";
}
