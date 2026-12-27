#!/usr/bin/env node
// `pnpm dev`: start the API, worker, web app, and sandbox supervisor for this checkout.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPnpm, spawnPnpm } from "./pnpm.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPackage = path.join(root, "packages/db");
const require = createRequire(path.join(dbPackage, "package.json"));
const { Client } = require("pg");
const dotenv = require("dotenv");

const DEFAULT_PORTS = { web: 5173, api: 3100, supervisor: 7091 };
const PORT_STEP = 10;
const SERVICES = ["@saygoru/api", "@saygoru/worker", "@saygoru/web", "@saygoru/sandbox-supervisor"];

const fileEnv = existsSync(path.join(root, ".env"))
  ? dotenv.parse(readFileSync(path.join(root, ".env")))
  : {};
const setting = (name) => process.env[name] ?? fileEnv[name];
const log = (message) => process.stdout.write(`[dev] ${message}\n`);

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function choosePorts() {
  for (let block = 0; block < 50; block += 1) {
    const ports = Object.fromEntries(
      Object.entries(DEFAULT_PORTS).map(([name, port]) => [name, port + block * PORT_STEP]),
    );
    const free = await Promise.all(Object.values(ports).map(portFree));
    if (free.every(Boolean)) return ports;
  }
  throw new Error("No free port block found near the defaults. Set WEB_PORT and API_PORT in .env.");
}

function portEnv({ web, api, supervisor }) {
  const webUrl = `http://127.0.0.1:${web}`;
  const apiUrl = `http://127.0.0.1:${api}`;
  return {
    WEB_PORT: String(web),
    WEB_ORIGIN: webUrl,
    BETTER_AUTH_URL: webUrl,
    API_PORT: String(api),
    API_URL: apiUrl,
    API_PROXY_TARGET: apiUrl,
    SUPERVISOR_PORT: String(supervisor),
    SANDBOX_SUPERVISOR_URL: `http://127.0.0.1:${supervisor}`,
  };
}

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

function generateClientIfStale(env) {
  const client = path.join(dbPackage, "src/generated/prisma/client.ts");
  const schema = path.join(dbPackage, "prisma/schema.prisma");
  if (existsSync(client) && statSync(client).mtimeMs >= statSync(schema).mtimeMs) return;
  log("Generating the Prisma client");
  runPnpm(["--filter", "@saygoru/db", "generate"], {
    cwd: root,
    env,
    stdio: "inherit",
  });
}

const env = { ...fileEnv, ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };

let ports = null;
if (!setting("WEB_PORT") && !setting("API_PORT")) {
  ports = await choosePorts();
  Object.assign(env, portEnv(ports));
}

const shared = { url: setting("DATABASE_URL"), migrationUrl: setting("DATABASE_MIGRATION_URL") };
if (!(await connects(shared.migrationUrl)))
  throw new Error("Start Postgres with pnpm db:up before pnpm dev");
Object.assign(env, {
  DATABASE_URL: shared.url,
  DATABASE_MIGRATION_URL: shared.migrationUrl,
  DATA_DIR: path.resolve(root, setting("DATA_DIR") || "./data"),
});
generateClientIfStale(env);
// Checkouts starting together would otherwise grant the server-wide runtime role at the same
// moment and fail. Advisory locks are per database, so every checkout locks the shared one.
const migrationLock = new Client({ connectionString: shared.migrationUrl });
await migrationLock.connect();
try {
  await migrationLock.query("SELECT pg_advisory_lock(hashtext('saygoru dev migrate'))");
  runPnpm(["db:migrate"], { cwd: root, env, stdio: "inherit" });
} finally {
  await migrationLock.end();
}

if (ports) log(`Open http://127.0.0.1:${ports.web}`);
const bundledWeb = setting("SAYGORU_BUNDLED_WEB") === "1";
if (bundledWeb)
  runPnpm(["--filter", "@saygoru/web", "build"], { cwd: root, env, stdio: "inherit" });
const tasks = SERVICES.map((name) =>
  name === "@saygoru/web" && bundledWeb ? `${name}#preview` : `${name}#dev`,
);
const turbo = spawnPnpm(["exec", "turbo", "run", "--env-mode=loose", ...tasks], {
  cwd: root,
  env,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => turbo.kill(signal));
turbo.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
