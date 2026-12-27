import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const configSchema = z.object({
  serverUrl: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
      );
    }),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  root: z.string().refine(path.isAbsolute),
  screenDriver: z.string().refine(path.isAbsolute).optional(),
  enabled: z.boolean(),
});

/** Screen snapshots and per-agent host workspaces must stay private to the service user. */
export async function prepareHostDeviceRoot(root: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (
    !info.isDirectory() ||
    (info.mode & 0o077) !== 0 ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw new Error("Host workspace must be a private directory owned by the service user.");
}

/** Host credentials stay in a private file, never command arguments or environment variables. */
export async function readHostDeviceConfig(file: string) {
  try {
    const info = await lstat(file);
    if (
      !info.isFile() ||
      info.size > 8192 ||
      (info.mode & 0o077) !== 0 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new Error();
    return configSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    // Neither schema errors nor filesystem errors may echo credentials or private paths.
    throw new Error("Host connection configuration must be valid and readable only by its owner.");
  }
}
