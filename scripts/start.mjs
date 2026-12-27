#!/usr/bin/env node
// `pnpm start`: run Saygoru for real, not for development. Starts Postgres if it is down,
// applies migrations, builds the current code once, then runs the API, worker, web app and
// sandbox supervisor without file watching. If any of them exits, everything stops with an
// error so the service manager (systemd, launchd) restarts the whole set cleanly.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { migrateEnvFile } from "./migrate-env.mjs";
import { runPnpm, spawnPnpm } from "./pnpm.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPackage = path.join(root, "packages/db");
const require = createRequire(path.join(dbPackage, "package.json"));
const { Client } = require("pg");
const dotenv = require("dotenv");

const log = (message) => process.stdout.write(`[start] ${message}\n`);
// Settings named after the product's old name move to their SAYGORU_ names first.
const renamedSettings = migrateEnvFile(path.join(root, ".env"));
if (renamedSettings > 0) log(`Renamed ${renamedSettings} settings in .env to their SAYGORU_ names`);
const fileEnv = existsSync(path.join(root, ".env"))
  ? dotenv.parse(readFileSync(path.join(root, ".env")))
  : {};
const env = { ...fileEnv, ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
env.DATA_DIR = path.resolve(root, env.DATA_DIR || "./data");
const run = (args) => runPnpm(args, { cwd: root, env, stdio: "inherit" });

async function connects(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

/** At boot Docker may still be starting, so keep trying for a few minutes. */
async function ensureDatabase() {
  if (await connects(env.DATABASE_MIGRATION_URL)) return;
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    log(`Starting Postgres (attempt ${attempt})`);
    // On a Mac, Docker is an app; open it (in the background) if it isn't running yet.
    if (process.platform === "darwin" && attempt === 1) {
      spawnSync("open", ["-g", "-a", "Docker"], { stdio: "ignore" });
    }
    try {
      run(["db:up"]);
    } catch {
      // Docker not up yet; wait and retry.
    }
    if (await connects(env.DATABASE_MIGRATION_URL)) return;
    await sleep(5000);
  }
  throw new Error("Postgres did not come up. Check that Docker is running.");
}

function generateClientIfStale() {
  const client = path.join(dbPackage, "src/generated/prisma/client.ts");
  const schema = path.join(dbPackage, "prisma/schema.prisma");
  if (existsSync(client) && statSync(client).mtimeMs >= statSync(schema).mtimeMs) return;
  log("Generating the Prisma client");
  run(["--filter", "@saygoru/db", "generate"]);
}

async function migrate() {
  // Same lock as `pnpm dev`, so a dev checkout starting at the same moment waits its turn.
  const lock = new Client({ connectionString: env.DATABASE_MIGRATION_URL });
  await lock.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(hashtext('saygoru dev migrate'))");
    run(["db:migrate"]);
  } finally {
    await lock.end();
  }
}

await ensureDatabase();
generateClientIfStale();
await migrate();
log("Building");
run([
  "--filter",
  "@saygoru/api",
  "--filter",
  "@saygoru/worker",
  "--filter",
  "@saygoru/web",
  "build",
]);

const services = [
  ["api", ["--filter", "@saygoru/api", "start"]],
  ["worker", ["--filter", "@saygoru/worker", "start"]],
  ["web", ["--filter", "@saygoru/web", "preview"]],
  ["supervisor", ["--filter", "@saygoru/sandbox-supervisor", "start"]],
];
const children = new Map();
let stopping = false;

function stopAll(signal = "SIGTERM") {
  for (const child of children.values()) child.kill(signal);
}

for (const [name, args] of services) {
  const child = spawnPnpm(args, { cwd: root, env, stdio: ["ignore", "inherit", "inherit"] });
  children.set(name, child);
  child.on("exit", (code, signal) => {
    children.delete(name);
    if (!stopping) {
      stopping = true;
      log(
        `${name} stopped (${signal ?? `exit ${code}`}); stopping the rest so they restart together`,
      );
      process.exitCode = 1;
      stopAll();
    }
    if (children.size === 0) process.exit();
  });
}
log("Saygoru is running");

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    stopAll(signal);
    // Anything still running after 20s is force-stopped.
    setTimeout(() => stopAll("SIGKILL"), 20_000).unref();
  });
}
