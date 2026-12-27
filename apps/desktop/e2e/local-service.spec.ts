import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { _electron as electron, expect, test } from "@playwright/test";

/**
 * "This computer" opens the always-on Saygoru service. A stub server stands in for Saygoru and a
 * fake `systemctl` on PATH stands in for systemd, so no real service is touched.
 */
const APP_MARKER = "Saygoru on this computer";
const PROBE_PATH = "/.well-known/saygoru-desktop-stack";
const TOKEN_HEADER = "x-saygoru-desktop-stack-token";
const TOKEN = "c".repeat(64);

test.skip(process.platform !== "linux", "the local service is a systemd user service");

let server: Server;
let port: number;
let root: string;
let home: string;
let userData: string;
let app: ElectronApplication | undefined;

async function currentToken() {
  const env = await readFile(path.join(home, ".env"), "utf8").catch(() => "");
  return /^SAYGORU_DESKTOP_STACK_TOKEN=([a-f0-9]{64})$/m.exec(env)?.[1] ?? null;
}

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    if (request.url === PROBE_PATH) {
      const token = await currentToken();
      if (token === null || request.headers[TOKEN_HEADER] !== token) {
        response.writeHead(404).end("Not found");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, imageTag: "local" }));
      return;
    }
    if (request.url === "/rpc/health" && request.method === "POST") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ json: { ok: true, version: "0.1.0" } }));
      return;
    }
    if (request.url === "/api/monitoring/config") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ dsn: null }));
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saygoru</title></head><body><main>${APP_MARKER}</main></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("stub has no port");
  port = address.port;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test.beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "saygoru-desktop-service-"));
  home = path.join(root, "saygoru");
  userData = path.join(root, "user-data");
  await mkdir(home);
  await mkdir(path.join(root, "bin"));
  // Records every call; reports the service as running and as installed in `home`.
  const systemctl = path.join(root, "bin", "systemctl");
  await writeFile(
    systemctl,
    [
      "#!/bin/sh",
      `echo "$*" >> '${path.join(root, "systemctl.log")}'`,
      'case "$2" in',
      `  show) printf 'WorkingDirectory=${home}\\nLoadState=loaded\\n' ;;`,
      "  is-active) echo active ;;",
      "esac",
    ].join("\n"),
  );
  await chmod(systemctl, 0o755);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(root, { recursive: true, force: true });
});

function launch() {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    SAYGORU_PERFORMANCE_USER_DATA: userData,
    PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
  };
  delete env.SAYGORU_WEB_URL;
  delete env.SAYGORU_HOME;
  return electron.launch({ args: ["."], cwd: path.resolve(import.meta.dirname, ".."), env });
}

async function systemctlCalls() {
  return (await readFile(path.join(root, "systemctl.log"), "utf8").catch(() => ""))
    .trim()
    .split("\n");
}

test("This computer opens the running Saygoru service and remembers it", async () => {
  await writeFile(
    path.join(home, ".env"),
    `WEB_PORT=${port}\nSAYGORU_DESKTOP_STACK_TOKEN=${TOKEN}\n`,
  );
  app = await launch();
  const setup = await app.firstWindow();
  await expect(setup.getByRole("heading", { name: "Welcome to Saygoru" })).toBeVisible();
  await expect(setup.getByRole("radio", { name: /This computer/ })).toBeChecked();
  await setup.screenshot({
    path: path.join(import.meta.dirname, "screenshots", "10-setup-this-computer.png"),
  });

  await setup.getByRole("button", { name: "Continue" }).click();
  const main = await app.waitForEvent("window", {
    predicate: (page) => page.url().startsWith(`http://127.0.0.1:${port}`),
  });
  await expect(main.getByText(APP_MARKER)).toBeVisible({ timeout: 15_000 });
  const saved = JSON.parse(await readFile(path.join(userData, "setup.json"), "utf8"));
  expect(saved).toEqual({ mode: "new", serverUrl: `http://127.0.0.1:${port}` });
  // The service was already running, so the app left it alone.
  expect((await systemctlCalls()).some((call) => /\b(re)?start\b/.test(call))).toBe(false);

  // The next launch goes straight to the app.
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow();
  await expect(reopened.getByText(APP_MARKER)).toBeVisible({ timeout: 15_000 });
});

test("a Saygoru without the app token gets one and is restarted to apply it", async () => {
  await writeFile(path.join(home, ".env"), `WEB_PORT=${port}`);
  app = await launch();
  const setup = await app.firstWindow();
  await setup.getByRole("button", { name: "Continue" }).click();
  const main = await app.waitForEvent("window", {
    predicate: (page) => page.url().startsWith(`http://127.0.0.1:${port}`),
  });
  await expect(main.getByText(APP_MARKER)).toBeVisible({ timeout: 15_000 });
  expect(await currentToken()).toMatch(/^[a-f0-9]{64}$/);
  expect(await systemctlCalls()).toContain("--user restart saygoru.service");
});

test("explains how to install Saygoru when there is no service", async () => {
  await writeFile(
    path.join(root, "bin", "systemctl"),
    "#!/bin/sh\ncase \"$2\" in show) printf 'WorkingDirectory=\\nLoadState=not-found\\n' ;; esac\n",
  );
  app = await launch();
  const setup = await app.firstWindow();
  await setup.getByRole("button", { name: "Continue" }).click();
  await expect(setup.locator("#stack-phase")).toContainText("pnpm service:install");
  await expect(setup.getByRole("button", { name: "Check again" })).toBeVisible();
});
