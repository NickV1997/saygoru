import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LAUNCHD_LABEL,
  LocalServiceController,
  NOT_INSTALLED,
  parseEnv,
  plistString,
  type RunCommand,
  SERVICE_TOKEN_ENV,
  serviceWebUrl,
  UNSUPPORTED,
} from "./local-service.js";

const TOKEN = "a".repeat(64);
const NEW_TOKEN = "b".repeat(64);
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "saygoru-service-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A systemd stand-in: records calls and answers `is-active` from a script of states. */
function systemd(options: { installed?: boolean; active?: string[]; startCode?: number } = {}) {
  const calls: string[] = [];
  const active = [...(options.active ?? ["active"])];
  const run: RunCommand = async (_command, args) => {
    const verb = args[1];
    calls.push(args.slice(1).join(" "));
    if (verb === "show") {
      return options.installed === false
        ? { code: 0, stdout: "WorkingDirectory=\nLoadState=not-found\n", stderr: "" }
        : { code: 0, stdout: `WorkingDirectory=${dir}\nLoadState=loaded\n`, stderr: "" };
    }
    if (verb === "is-active") {
      const state = active.length > 1 ? active.shift()! : active[0]!;
      return { code: state === "active" ? 0 : 3, stdout: `${state}\n`, stderr: "" };
    }
    if (verb === "start" || verb === "restart") {
      return { code: options.startCode ?? 0, stdout: "", stderr: options.startCode ? "boom" : "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { run, calls };
}

function controller(
  run: RunCommand,
  probe: (url: string, token: string) => string | null,
  extra: Partial<ConstructorParameters<typeof LocalServiceController>[0]> = {},
) {
  return new LocalServiceController({
    platform: "linux",
    env: {},
    run,
    probe: async (url, _signal, token) => probe(url, token),
    randomHex: () => NEW_TOKEN,
    sleep: async () => undefined,
    ...extra,
  });
}

describe("parseEnv", () => {
  it("reads quoted, exported and commented values; later lines win", () => {
    const env = parseEnv(
      "A=1\nexport B=\"two words\"\nC=three # note\nD='x'\n# E=no\nA=again\nbad line\n",
    );
    expect(Object.fromEntries(env)).toEqual({ A: "again", B: "two words", C: "three", D: "x" });
  });
});

describe("serviceWebUrl", () => {
  it("opens the loopback origin Saygoru trusts for sign-in", () => {
    const env = parseEnv("WEB_ORIGIN=http://localhost:5174/\nWEB_PORT=5173");
    expect(serviceWebUrl(env, "http://127.0.0.1:1")).toBe("http://localhost:5174");
  });
  it("stays on this computer when the web origin is a public or tailnet address", () => {
    const env = parseEnv("WEB_ORIGIN=https://workstation.tail.ts.net\nWEB_PORT=5200");
    expect(serviceWebUrl(env, "http://127.0.0.1:1")).toBe("http://127.0.0.1:5200");
  });
  it("falls back when nothing usable is set", () => {
    expect(serviceWebUrl(parseEnv("WEB_PORT=nope"), "http://127.0.0.1:5173")).toBe(
      "http://127.0.0.1:5173",
    );
  });
});

describe("LocalServiceController", () => {
  it("finds the install through the service and reuses a running, token-matched Saygoru", async () => {
    await writeFile(
      path.join(dir, ".env"),
      `WEB_ORIGIN=http://127.0.0.1:5173\n${SERVICE_TOKEN_ENV}=${TOKEN}\n`,
    );
    const { run, calls } = systemd();
    const service = controller(run, (url, token) =>
      url === "http://127.0.0.1:5173" && token === TOKEN ? "local" : null,
    );
    const state = await service.start();
    expect(state.phase).toBe("ready");
    expect(service.webUrl()).toBe("http://127.0.0.1:5173");
    expect(service.token()).toBe(TOKEN);
    expect(calls.some((call) => call.startsWith("start") || call.startsWith("restart"))).toBe(
      false,
    );
    expect(await service.matchesDesiredStack()).toBe(true);
    expect(await service.matchesDesiredStack("http://127.0.0.1:9999")).toBe(false);
  });

  it("starts a stopped service and waits until it answers", async () => {
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const { run, calls } = systemd({ active: ["inactive", "activating", "active"] });
    let probes = 0;
    const phases: string[] = [];
    const service = controller(run, () => (++probes >= 3 ? "local" : null), {
      onState: (next) => phases.push(next.phase),
    });
    const state = await service.start();
    expect(state.phase).toBe("ready");
    expect(calls).toContain("start saygoru.service");
    expect(phases).toEqual(
      expect.arrayContaining(["checking-docker", "starting", "waiting-healthy", "ready"]),
    );
    expect(service.webUrl()).toBe("http://127.0.0.1:5173");
  });

  it("adds a private token once and restarts the service so it takes effect", async () => {
    await writeFile(path.join(dir, ".env"), "WEB_PORT=5173");
    const { run, calls } = systemd();
    const service = controller(run, (_url, token) => (token === NEW_TOKEN ? "local" : null));
    expect((await service.start()).phase).toBe("ready");
    const env = await readFile(path.join(dir, ".env"), "utf8");
    expect(env).toBe(
      `WEB_PORT=5173\n# Lets the Saygoru desktop app recognise this server.\n${SERVICE_TOKEN_ENV}=${NEW_TOKEN}\n`,
    );
    expect(calls).toContain("restart saygoru.service");
    // A second start finds the token and leaves the running service alone.
    calls.length = 0;
    expect((await service.start()).phase).toBe("ready");
    expect(calls.filter((call) => call.includes("restart"))).toEqual([]);
    expect((await stat(path.join(dir, ".env"))).isFile()).toBe(true);
  });

  it("explains how to install when there is no service", async () => {
    const { run } = systemd({ installed: false });
    const state = await controller(run, () => "local").start();
    expect(state).toMatchObject({ phase: "docker-missing", message: NOT_INSTALLED });
  });

  it("uses SAYGORU_HOME without a service manager, and says so on Windows without it", async () => {
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const windows = controller(systemd().run, () => "local", { platform: "win32" });
    expect((await windows.start()).message).toBe(UNSUPPORTED);
    const linux = controller(systemd({ installed: false }).run, () => "local", {
      env: { SAYGORU_HOME: dir },
    });
    expect((await linux.start()).phase).toBe("ready");
  });

  it("reports a failed start or a service that never answers", async () => {
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const failedStart = controller(systemd({ active: ["inactive"], startCode: 1 }).run, () => null);
    const failed = await failedStart.start();
    expect(failed.phase).toBe("failed");
    expect(failed.output).toContain("boom");

    const crashed = controller(systemd({ active: ["inactive", "failed"] }).run, () => null);
    expect((await crashed.start()).phase).toBe("failed");

    const slow = controller(systemd().run, () => null, { readyTimeoutMs: 0 });
    expect((await slow.start()).message).toMatch(/longer than usual/);
  });

  it("joins a start already in flight and cancels it on stop", async () => {
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const service = controller(systemd().run, () => null, {
      sleep: (_ms, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve())),
    });
    const first = service.start();
    expect(service.start()).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const stopped = await service.stop();
    expect(stopped.phase).toBe("idle");
    expect((await first).phase).toBe("idle");
  });
});

describe("on macOS (launchd)", () => {
  /** A launchd stand-in: the agent is loaded once bootstrapped and running once kicked. */
  function launchd(options: { loaded?: boolean; running?: boolean } = {}) {
    const calls: string[] = [];
    let loaded = options.loaded ?? true;
    let running = options.running ?? true;
    const run: RunCommand = async (command, args) => {
      calls.push(`${command} ${args.join(" ")}`);
      const [verb] = args;
      if (verb === "print") {
        return loaded
          ? {
              code: 0,
              stdout: `gui/501/${LAUNCHD_LABEL} = {\n\tstate = ${running ? "running" : "not running"}\n}\n`,
              stderr: "",
            }
          : { code: 113, stdout: "", stderr: "Could not find service" };
      }
      if (verb === "bootstrap") {
        loaded = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (verb === "kickstart") {
        running = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    return { run, calls };
  }

  async function writeAgent(workingDirectory: string) {
    const agents = path.join(dir, "home", "Library", "LaunchAgents");
    await mkdir(agents, { recursive: true });
    await writeFile(
      path.join(agents, `${LAUNCHD_LABEL}.plist`),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>Label</key>\n<string>${LAUNCHD_LABEL}</string>\n<key>WorkingDirectory</key>\n<string>${workingDirectory}</string>\n</dict></plist>\n`,
    );
  }

  const mac = (run: RunCommand, probe: (url: string, token: string) => string | null) =>
    controller(run, probe, { platform: "darwin", home: path.join(dir, "home"), uid: 501 });

  it("reads plist strings, unescaping XML", () => {
    expect(
      plistString(
        "<key>WorkingDirectory</key>\n\t<string>/Users/a &amp; b/saygoru</string>",
        "WorkingDirectory",
      ),
    ).toBe("/Users/a & b/saygoru");
    expect(plistString("<key>Label</key><string>x</string>", "WorkingDirectory")).toBeNull();
  });

  it("finds the install through the launch agent and reuses a running Saygoru", async () => {
    await writeAgent(dir);
    await writeFile(path.join(dir, ".env"), `WEB_PORT=5180\n${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const { run, calls } = launchd();
    const service = mac(run, (url, token) =>
      url === "http://127.0.0.1:5180" && token === TOKEN ? "local" : null,
    );
    expect((await service.start()).phase).toBe("ready");
    expect(calls).toEqual([`launchctl print gui/501/${LAUNCHD_LABEL}`]);
  });

  it("loads and starts an agent that is not running", async () => {
    await writeAgent(dir);
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const { run, calls } = launchd({ loaded: false, running: false });
    const service = mac(run, () => "local");
    expect((await service.start()).phase).toBe("ready");
    expect(calls).toContain(
      `launchctl bootstrap gui/501 ${path.join(dir, "home", "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`)}`,
    );
    expect(calls).toContain(`launchctl kickstart gui/501/${LAUNCHD_LABEL}`);
  });

  it("restarts the agent after adding the app token", async () => {
    await writeAgent(dir);
    await writeFile(path.join(dir, ".env"), "WEB_PORT=5173\n");
    const { run, calls } = launchd();
    const service = mac(run, (_url, token) => (token === NEW_TOKEN ? "local" : null));
    expect((await service.start()).phase).toBe("ready");
    expect(calls).toContain(`launchctl kickstart -k gui/501/${LAUNCHD_LABEL}`);
  });

  it("explains how to install when there is no launch agent, and points at the log", async () => {
    const { run } = launchd({ loaded: false });
    expect(await mac(run, () => "local").start()).toMatchObject({
      phase: "docker-missing",
      message: NOT_INSTALLED,
    });
    await writeAgent(dir);
    await writeFile(path.join(dir, ".env"), `${SERVICE_TOKEN_ENV}=${TOKEN}\n`);
    const slow = controller(launchd().run, () => null, {
      platform: "darwin",
      home: path.join(dir, "home"),
      uid: 501,
      readyTimeoutMs: 0,
    });
    expect((await slow.start()).message).toContain("Library/Logs/Saygoru/saygoru.log");
  });
});
