import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import type { DesktopLocalStackState } from "@saygoru/contracts";

/**
 * Saygoru is local-first: it runs on this computer as an always-on user service installed by
 * scripts/install-service.sh (a systemd user service on Linux, a launchd agent on macOS), not
 * as containers the app starts. "This computer" means that service. The app finds the install
 * through the service, makes sure it is running, and proves it is talking to it with a private
 * token kept in the install's `.env`.
 */
export const SERVICE_NAME = "saygoru.service";
export const LAUNCHD_LABEL = "dev.saygoru";
export const SERVICE_TOKEN_ENV = "SAYGORU_DESKTOP_STACK_TOKEN";
export const SERVICE_READY_TIMEOUT_MS = 180_000;

const TOKEN = /^[a-f0-9]{64}$/;
const POLL_MS = 2_000;
const SYSTEMCTL_TIMEOUT_MS = 30_000;
const MAX_ENV_BYTES = 256 * 1024;

export const NOT_INSTALLED =
  "Saygoru isn't set up on this computer yet. In the Saygoru folder run “pnpm service:install”, then check again.";
export const UNSUPPORTED =
  "On this computer, start Saygoru yourself and connect to it as an existing instance.";
const LINUX_LOGS = "Run “journalctl --user -u saygoru” to see why, then retry.";
const MAC_LOGS = "Open ~/Library/Logs/Saygoru/saygoru.log to see why, then retry.";
const READ_FAILED = "Could not read Saygoru's settings. Check the .env file, then retry.";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type RunCommand = (
  command: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal },
) => Promise<RunResult>;

export interface LocalServiceDeps {
  platform: string;
  env: NodeJS.ProcessEnv;
  /** The user's home folder; where launchd agents live on macOS. */
  home?: string;
  /** The user id; launchd addresses this user's agents as gui/<uid>. */
  uid?: number;
  run: RunCommand;
  /** Answers the private probe; returns non-null only for the Saygoru that holds `token`. */
  probe: (url: string, signal: AbortSignal, token: string) => Promise<string | null>;
  randomHex: (bytes: number) => string;
  onState?: (state: DesktopLocalStackState) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readyTimeoutMs?: number;
  /** Fallback when the install sets no web address of its own. */
  defaultWebUrl?: string;
}

export interface ServiceInstall {
  dir: string;
  envFile: string;
  webUrl: string;
  token: string | null;
}

/** Parses the subset of dotenv syntax Saygoru's `.env` uses; later lines win, like dotenv-cli. */
export function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!match) continue;
    let value = match[2]!.trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    values.set(match[1]!, value);
  }
  return values;
}

/**
 * The local address the app opens. Saygoru trusts its WEB_ORIGIN for sign-in, so a loopback
 * WEB_ORIGIN is used as is; otherwise the web port on 127.0.0.1. Staying on loopback keeps the
 * app working when the tailnet is down and means the private token never leaves this computer.
 */
export function serviceWebUrl(env: Map<string, string>, fallback: string): string {
  const origin = env.get("WEB_ORIGIN")?.trim();
  if (origin) {
    try {
      const url = new URL(origin);
      if (
        url.protocol === "http:" &&
        (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
        !url.username &&
        !url.password
      )
        return url.origin;
    } catch {
      /* fall through */
    }
  }
  const port = Number(env.get("WEB_PORT"));
  if (Number.isInteger(port) && port >= 1 && port <= 65535) return `http://127.0.0.1:${port}`;
  return fallback;
}

/** How the app talks to the operating system's service manager. */
interface ServiceManager {
  /** The folder the installed service runs Saygoru from, or "" when it is not installed. */
  installedDir(): Promise<string>;
  status(signal: AbortSignal): Promise<"active" | "inactive" | "failed">;
  start(restart: boolean, signal: AbortSignal): Promise<RunResult>;
  logsHint: string;
}

function systemdManager(deps: LocalServiceDeps): ServiceManager {
  const systemctl = (args: string[], signal?: AbortSignal) =>
    deps.run("systemctl", ["--user", ...args], { timeoutMs: SYSTEMCTL_TIMEOUT_MS, signal });
  return {
    logsHint: LINUX_LOGS,
    async installedDir() {
      const shown = await systemctl([
        "show",
        SERVICE_NAME,
        "--property=WorkingDirectory,LoadState",
      ]).catch(() => null);
      const props = parseEnv(shown?.stdout ?? "");
      return props.get("LoadState") === "loaded" ? (props.get("WorkingDirectory") ?? "") : "";
    },
    async status(signal) {
      const state = (await systemctl(["is-active", SERVICE_NAME], signal)).stdout.trim();
      return state === "active" ? "active" : state === "failed" ? "failed" : "inactive";
    },
    start: (restart, signal) => systemctl([restart ? "restart" : "start", SERVICE_NAME], signal),
  };
}

/** Reads one string value from a plist written by install-service.sh. */
export function plistString(xml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`<key>${escaped}</key>\\s*<string>([^<]*)</string>`).exec(xml);
  if (!match) return null;
  return match[1]!
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function launchdManager(deps: LocalServiceDeps): ServiceManager {
  const home = deps.home ?? deps.env.HOME ?? "";
  const plist = path.join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
  const domain = `gui/${deps.uid ?? 0}`;
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const launchctl = (args: string[], signal?: AbortSignal) =>
    deps.run("launchctl", args, { timeoutMs: SYSTEMCTL_TIMEOUT_MS, signal });
  return {
    logsHint: MAC_LOGS,
    async installedDir() {
      const xml = await readFile(plist, "utf8").catch(() => null);
      return xml === null ? "" : (plistString(xml, "WorkingDirectory") ?? "");
    },
    async status(signal) {
      const shown = await launchctl(["print", target], signal);
      if (shown.code !== 0) return "inactive";
      return /^\s*state = running\s*$/m.test(shown.stdout) ? "active" : "inactive";
    },
    async start(restart, signal) {
      // An agent that was unloaded (booted out) has to be loaded again before it can start.
      if ((await launchctl(["print", target], signal)).code !== 0) {
        const loaded = await launchctl(["bootstrap", domain, plist], signal);
        if (loaded.code !== 0) return loaded;
      }
      return launchctl(restart ? ["kickstart", "-k", target] : ["kickstart", target], signal);
    },
  };
}

function serviceManager(deps: LocalServiceDeps): ServiceManager | null {
  if (deps.platform === "linux") return systemdManager(deps);
  if (deps.platform === "darwin") return launchdManager(deps);
  return null;
}

function initialState(): DesktopLocalStackState {
  return { phase: "idle", message: null, output: [], layerBytes: {}, imageTag: "local" };
}

function defaultSleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export class LocalServiceController {
  private current = initialState();
  private install: ServiceInstall | null = null;
  private running: Promise<DesktopLocalStackState> | null = null;
  private inFlight: AbortController | null = null;
  private readonly fallbackUrl: string;
  private readonly manager: ServiceManager | null;

  constructor(private readonly deps: LocalServiceDeps) {
    this.fallbackUrl = deps.defaultWebUrl ?? "http://127.0.0.1:5173";
    this.manager = serviceManager(deps);
  }

  webUrl(): string {
    return this.install?.webUrl ?? this.fallbackUrl;
  }

  state(): DesktopLocalStackState {
    return this.current;
  }

  /** The private token, for main-process requests only; never handed to a renderer. */
  token(): string | null {
    return this.install?.token ?? null;
  }

  /** Re-reads where Saygoru is installed and how it is reached. Never starts anything. */
  async refresh(): Promise<ServiceInstall | null> {
    this.install = await this.locate();
    return this.install;
  }

  /** True only when the running Saygoru answers with this install's private token. */
  async matchesDesiredStack(url = this.webUrl()): Promise<boolean> {
    const install = this.install ?? (await this.refresh().catch(() => null));
    if (install?.token == null || url !== install.webUrl) return false;
    try {
      return (await this.deps.probe(url, AbortSignal.timeout(POLL_MS * 2), install.token)) !== null;
    } catch {
      return false;
    }
  }

  /** Makes sure the service runs and answers; joins an attempt already in flight. */
  start(): Promise<DesktopLocalStackState> {
    if (this.running !== null) return this.running;
    const attempt = this.run().finally(() => {
      if (this.running === attempt) this.running = null;
    });
    this.running = attempt;
    return attempt;
  }

  abort() {
    this.inFlight?.abort();
  }

  /** Saygoru is always on, so the app never stops it; this only cancels a pending start. */
  async stop(): Promise<DesktopLocalStackState> {
    this.abort();
    await this.running?.catch(() => undefined);
    return this.current;
  }

  private set(next: Partial<DesktopLocalStackState>) {
    this.current = { ...this.current, ...next };
    this.deps.onState?.(this.current);
  }

  private async run(): Promise<DesktopLocalStackState> {
    const controller = new AbortController();
    this.inFlight = controller;
    try {
      await this.attempt(controller.signal);
    } catch {
      if (!controller.signal.aborted) this.set({ phase: "failed", message: READ_FAILED });
    } finally {
      if (this.inFlight === controller) this.inFlight = null;
    }
    if (controller.signal.aborted && this.current.phase !== "ready") this.set(initialState());
    return this.current;
  }

  private async attempt(signal: AbortSignal) {
    this.set({ phase: "checking-docker", message: null, output: [] });
    if (this.manager === null && !this.deps.env.SAYGORU_HOME) {
      this.set({ phase: "docker-missing", message: UNSUPPORTED });
      return;
    }
    let install = await this.refresh();
    if (install === null) {
      this.set({ phase: "docker-missing", message: NOT_INSTALLED });
      return;
    }
    this.set({ phase: "preparing" });

    let restart = false;
    if (install.token === null) {
      // The server reads the token at start, so it has to restart to learn it.
      const token = this.deps.randomHex(32);
      if (!TOKEN.test(token)) throw new Error("Token generator returned invalid data.");
      const existing = await readFile(install.envFile, "utf8").catch(() => "");
      const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
      await appendFile(
        install.envFile,
        `${separator}# Lets the Saygoru desktop app recognise this server.\n${SERVICE_TOKEN_ENV}=${token}\n`,
        { mode: 0o600 },
      );
      install = { ...install, token };
      this.install = install;
      restart = true;
    }
    if (signal.aborted) return;

    const manager = this.manager;
    const logs = manager?.logsHint ?? "";
    const active = manager ? await manager.status(signal) : "active";
    if (manager && (restart || active !== "active")) {
      this.set({ phase: "starting" });
      this.output(restart ? "Restarting Saygoru to apply the app token…" : "Starting Saygoru…");
      const started = await manager.start(restart, signal);
      if (signal.aborted) return;
      if (started.code !== 0) {
        this.output(started.stderr.trim() || started.stdout.trim());
        this.set({ phase: "failed", message: `Saygoru did not start. ${logs}` });
        return;
      }
    }

    this.set({ phase: "waiting-healthy" });
    const sleep = this.deps.sleep ?? defaultSleep;
    const deadline = Date.now() + (this.deps.readyTimeoutMs ?? SERVICE_READY_TIMEOUT_MS);
    while (!signal.aborted) {
      if (await this.matchesDesiredStack(install.webUrl)) {
        this.set({ phase: "ready", message: null });
        return;
      }
      if (manager && (await manager.status(signal)) === "failed") {
        this.set({ phase: "failed", message: `Saygoru did not start. ${logs}` });
        return;
      }
      if (Date.now() >= deadline) {
        this.set({
          phase: "failed",
          message: `Saygoru is taking longer than usual to start. ${logs}`.trim(),
        });
        return;
      }
      await sleep(POLL_MS, signal);
    }
  }

  private output(line: string) {
    if (!line) return;
    this.set({ output: [...this.current.output, ...line.split("\n")].slice(-20) });
  }

  /** SAYGORU_HOME wins; otherwise the folder the installed service runs from. */
  private async locate(): Promise<ServiceInstall | null> {
    let dir = this.deps.env.SAYGORU_HOME?.trim() || "";
    if (!dir && this.manager) dir = await this.manager.installedDir();
    if (!dir || !path.isAbsolute(dir)) return null;
    const envFile = path.join(dir, ".env");
    let text: string;
    try {
      const buffer = await readFile(envFile);
      if (buffer.byteLength > MAX_ENV_BYTES) throw new Error("Settings file is too large.");
      text = buffer.toString("utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const env = parseEnv(text);
    const token = env.get(SERVICE_TOKEN_ENV)?.trim() ?? "";
    return {
      dir,
      envFile,
      webUrl: serviceWebUrl(env, this.fallbackUrl),
      token: TOKEN.test(token) ? token : null,
    };
  }
}

/** Runs a command without a shell; a non-zero exit is a result, not an exception. */
export const runCommand: RunCommand = (command, args, { timeoutMs, signal }) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, signal, maxBuffer: 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: stdout ?? "", stderr: stderr ?? error?.message ?? "" });
      },
    );
  });
