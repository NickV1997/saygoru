import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { AdapterContext, ComputerRef, SandboxProvider } from "@saygoru/adapter-kit";
import { computerScopeKey, type PrismaClient } from "@saygoru/db";
import { localTeamDesktop, normalizeWorkspacePath, toComputerRef } from "./computer-support.js";

/**
 * Lets an agent on its own (dedicated) computer reach the owner's Team Computer: look around,
 * copy work in to continue it, and copy results back. The Team Computer is either the owner's
 * real Desktop on this machine (native) or a shared sandbox.
 */

export const TEAM_BRIDGE_LIMITS = {
  files: 400,
  bytes: 200 * 1024 * 1024,
  fileBytes: 100 * 1024 * 1024,
} as const;

export type TeamComputer =
  | { kind: "host"; root: string }
  | { kind: "sandbox"; ref: ComputerRef }
  | { error: string };

export interface BridgeFile {
  /** Relative to the copied item's parent, so a folder keeps its name and shape. */
  relative: string;
  content: Uint8Array;
}

export async function findTeamComputer(deps: {
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  spaceId: string;
  userId: string;
  context: AdapterContext;
}): Promise<TeamComputer> {
  const record = await deps.prisma.computer.findUnique({
    where: {
      scopeKey: computerScopeKey({ mode: "team", spaceId: deps.spaceId, userId: deps.userId }),
    },
  });
  if (!record) return { error: "There's no Team Computer in this space yet." };
  const kind = (await deps.sandbox.provisionKind?.(record.homeKey, deps.context)) ?? record.kind;
  const desktop = localTeamDesktop(kind, "team", deps.userId);
  if (desktop) return { kind: "host", root: desktop };
  if (record.state !== "running" || !record.providerRef) {
    return {
      error:
        "The Team Computer is switched off right now. Ask the user to start it, or ask an agent on the Team Computer to send the file.",
    };
  }
  return { kind: "sandbox", ref: toComputerRef(record) };
}

/** "~/Desktop/x", "Desktop/x", "/x" and "x" all mean x inside the Team Computer's root. */
export function teamRelativePath(raw: string, kind: "host" | "sandbox"): string {
  let value = raw.trim().replace(/\\/g, "/");
  value = value.replace(/^~\/?/, "");
  if (kind === "host") value = value.replace(/^\/?Desktop(\/|$)/, "");
  return normalizeWorkspacePath(value);
}

// ── The owner's real Desktop ──────────────────────────────────────────────────

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

async function hostTarget(root: string, relative: string): Promise<string> {
  const realRoot = await realpath(root);
  const target = await realpath(path.join(realRoot, relative));
  if (!inside(realRoot, target)) throw new Error("That path leaves the Team Computer's Desktop.");
  return target;
}

export async function hostList(root: string, relative: string) {
  const target = await hostTarget(root, relative);
  const entries = await readdir(target, { withFileTypes: true });
  const listed = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith("."))
      .map(async (entry) => {
        const child = path.posix.join(relative, entry.name);
        const info = await stat(path.join(target, entry.name)).catch(() => null);
        if (!info) return null;
        return {
          path: child,
          kind: info.isDirectory() ? ("dir" as const) : ("file" as const),
          size: info.size,
        };
      }),
  );
  return listed.filter((entry) => entry !== null);
}

export async function hostCollect(root: string, relative: string): Promise<BridgeFile[]> {
  const realRoot = await realpath(root);
  const start = await hostTarget(root, relative);
  const base = path.dirname(start);
  const files: BridgeFile[] = [];
  let bytes = 0;
  const visit = async (current: string) => {
    const info = await lstat(current);
    if (info.isSymbolicLink()) {
      const real = await realpath(current).catch(() => null);
      if (!real || !inside(realRoot, real)) return;
    }
    const resolved = await stat(current);
    if (resolved.isDirectory()) {
      for (const entry of await readdir(current)) {
        if (entry === "node_modules" || entry === ".git") continue;
        await visit(path.join(current, entry));
      }
      return;
    }
    if (!resolved.isFile()) return;
    if (resolved.size > TEAM_BRIDGE_LIMITS.fileBytes) {
      throw new Error(
        `${path.relative(base, current)} is over ${TEAM_BRIDGE_LIMITS.fileBytes / 1024 / 1024} MB.`,
      );
    }
    bytes += resolved.size;
    if (files.length >= TEAM_BRIDGE_LIMITS.files || bytes > TEAM_BRIDGE_LIMITS.bytes) {
      throw new Error(
        `That's more than ${TEAM_BRIDGE_LIMITS.files} files or ${TEAM_BRIDGE_LIMITS.bytes / 1024 / 1024} MB. Copy a smaller folder.`,
      );
    }
    files.push({
      relative: path.relative(base, current).split(path.sep).join("/"),
      content: await readFile(current),
    });
  };
  await visit(start);
  return files;
}

/** Paths among these that already exist on the Desktop, checked before anything is written. */
export async function hostExisting(root: string, relatives: readonly string[]): Promise<string[]> {
  const realRoot = await realpath(root);
  const found: string[] = [];
  for (const relative of relatives) {
    const normalized = normalizeWorkspacePath(relative);
    if (await lstat(path.join(realRoot, normalized)).catch(() => null)) found.push(normalized);
  }
  return found;
}

/** Writes under the Desktop, never through a link, and never over a file unless asked. */
export async function hostWrite(
  root: string,
  relative: string,
  content: Uint8Array,
  overwrite: boolean,
) {
  const realRoot = await realpath(root);
  const normalized = normalizeWorkspacePath(relative);
  const target = path.join(realRoot, normalized);
  const parent = path.dirname(target);
  await mkdir(parent, { recursive: true });
  if (!inside(realRoot, await realpath(parent)))
    throw new Error("That path leaves the Team Computer's Desktop.");
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink())
    throw new Error(`${normalized} is a link; not writing through it.`);
  if (existing && !overwrite) throw new Error(`${normalized} already exists on the Team Computer.`);
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_NOFOLLOW |
    (overwrite ? constants.O_TRUNC : constants.O_EXCL);
  const handle = await open(target, flags, 0o644);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

// ── Any sandbox computer ──────────────────────────────────────────────────────

export async function sandboxCollect(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  start: string,
  context: AdapterContext,
): Promise<BridgeFile[]> {
  const base = path.posix.dirname(start);
  const strip = (value: string) =>
    base === "." || base === "/" || base === ""
      ? value.replace(/^\/+/, "")
      : path.posix.relative(base, value);
  const files: BridgeFile[] = [];
  let bytes = 0;
  const take = async (filePath: string) => {
    const content = await sandbox.readFile(computer, filePath, context, {
      maxBytes: TEAM_BRIDGE_LIMITS.fileBytes,
    });
    bytes += content.byteLength;
    if (files.length >= TEAM_BRIDGE_LIMITS.files || bytes > TEAM_BRIDGE_LIMITS.bytes) {
      throw new Error(
        `That's more than ${TEAM_BRIDGE_LIMITS.files} files or ${TEAM_BRIDGE_LIMITS.bytes / 1024 / 1024} MB. Copy a smaller folder.`,
      );
    }
    files.push({ relative: strip(filePath), content });
  };
  const walk = async (directory: string) => {
    for (const entry of await sandbox.listFiles(computer, directory, context)) {
      const name = path.posix.basename(entry.path);
      if (name === "node_modules" || name === ".git") continue;
      if (entry.kind === "dir") await walk(entry.path);
      else await take(entry.path);
    }
  };
  // A path that lists is a folder; one that doesn't is read as a file.
  const listed = await sandbox.listFiles(computer, start, context).catch(() => null);
  if (listed?.length) {
    await walk(start);
    return files;
  }
  try {
    await take(start);
  } catch (error) {
    // An empty folder lists as nothing and can't be read: nothing to copy.
    if (!listed) throw error;
  }
  return files;
}
