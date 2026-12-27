import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { HostScreen, HostScreenAction, HostScreenObservation } from "./host-screen.js";
import {
  actThenObserve,
  boundedHostScreenTree,
  HOST_SCREEN_MAX_ELEMENTS,
  HOST_SCREEN_MAX_IMAGE_DIMENSION,
  HostScreenError,
} from "./host-screen.js";

/** The JSON envelope every agent-desktop command prints. */
export interface AgentDesktopEnvelope {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message?: string; disposition?: { retry?: string } };
}

/** Runs one agent-desktop command to completion and returns its envelope. */
export type AgentDesktopRun = (
  args: readonly string[],
  signal: AbortSignal,
) => Promise<AgentDesktopEnvelope>;

/** The platforms agent-desktop drives here; macOS uses cua-driver. */
export type AgentDesktopPlatform = "win32" | "linux";

export interface AgentDesktopHostScreenOptions {
  platform: AgentDesktopPlatform;
  run: AgentDesktopRun;
  /** This app's own process. Driving it could answer its own approval cards. */
  selfPid: number;
  /** Shrinks a PNG so its long edge is at most `maxDimension`. */
  fitImage?: (
    png: Buffer,
    maxDimension: number,
  ) => { png: Buffer; width: number; height: number } | undefined;
  /**
   * Drive the user's real pointer and keyboard and bring the app forward, rather than working
   * in the background. On Wayland only the portals offer that input, through `wayland`.
   */
  fullControl?: { wayland?: WaylandInput };
}

export type WaylandModifier = "ctrl" | "shift" | "alt" | "super";

/**
 * The user's real pointer and keyboard on a Wayland desktop. Points are pixels of the latest
 * `capture`, which shows the whole desktop.
 */
export interface WaylandInput {
  capture(signal: AbortSignal): Promise<{ png: Buffer; width: number; height: number }>;
  click(
    x: number,
    y: number,
    options: { button: "left" | "right"; count: number },
    signal: AbortSignal,
  ): Promise<void>;
  /** Wheel steps; positive scrolls down and right. */
  scroll(
    x: number,
    y: number,
    steps: { dx: number; dy: number },
    signal: AbortSignal,
  ): Promise<void>;
  type(text: string, signal: AbortSignal): Promise<void>;
  press(key: string, modifiers: readonly WaylandModifier[], signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export const SCREEN_DRIVER_BLOCKED_MESSAGE =
  "Windows stopped screen control from starting on this computer. Security settings such as Smart App Control can block it; ask the user to check them.";
export const SCREEN_DRIVER_START_MESSAGE =
  "Screen control couldn't start on this computer. Ask the user to quit and reopen Saygoru, then try again.";
export const SCREEN_ACCESSIBILITY_MESSAGE =
  "Screen control can't reach this computer's accessibility service. Ask the user to install at-spi2-core if it is missing, sign out and back in, then try again.";

const OS_NAME = { win32: "Windows", linux: "Linux" } as const;

/**
 * What the Linux driver needs from the signed-in desktop session: the display, the session bus
 * that carries AT-SPI and the portals, and the desktop entries `launch` resolves names from.
 */
const LINUX_SESSION_ENV = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_TYPE",
  "XDG_CURRENT_DESKTOP",
  "XDG_DATA_DIRS",
] as const;

export function agentDesktopEnvironment(
  platform: AgentDesktopPlatform,
  home: string,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = { ...getDefaultEnvironment(), AGENT_DESKTOP_HOME: home };
  if (platform === "linux")
    for (const name of LINUX_SESSION_ENV) {
      const value = source[name];
      if (value) env[name] = value;
    }
  return env;
}

interface AgentDesktopWindow {
  id: string;
  title?: string;
  app_name: string;
  pid: number;
  accessible?: boolean;
  minimized?: boolean;
  visible?: boolean;
  is_focused?: boolean;
  bounds?: Bounds;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How pixels of the latest screenshot of a window map to screen points. */
type Frame = { width: number; height: number } & (
  | { kind: "window"; bounds: Bounds }
  | { kind: "desktop"; scale: number }
);

interface AgentDesktopNode {
  ref_id?: string;
  role?: string;
  name?: string;
  value?: string;
  states?: string[];
  subtree_truncated?: boolean;
  children?: AgentDesktopNode[];
}

interface Target {
  name: string;
  windowId: string;
  title?: string;
  focused: boolean;
  bounds?: Bounds;
}

const LAUNCH_WAIT_MS = 4_000;
const OBSERVE_TIMEOUT_MS = "8000";
const REF = /^@([^:\s]+):e(\d+)$/;
// The OS calls the app primary shortcut modifier ctrl on Windows; cmd there is the Windows key.
const MODIFIERS = { cmd: "ctrl", ctrl: "ctrl", option: "alt", shift: "shift" } as const;

/** A command the CLI refused, with whether it may already have taken effect. */
class AgentDesktopError extends HostScreenError {
  constructor(
    message: string,
    readonly code: string,
    readonly notDelivered: boolean,
  ) {
    super(message);
  }
}

/**
 * Runs agent-desktop as this app's child, one process per command. Its state root stays apart
 * from any standalone install, and it reads only the environment it needs.
 */
export function agentDesktopCli(options: {
  platform: AgentDesktopPlatform;
  /** Resolves to the executable, fetching it first if needed. */
  command: () => Promise<string>;
  home: string;
}): AgentDesktopRun {
  return async (args, signal) => {
    const command = await options.command();
    return new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        {
          env: agentDesktopEnvironment(options.platform, options.home),
          signal,
          timeout: 60_000,
          maxBuffer: 64 * 1024 * 1024,
          windowsHide: true,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (signal.aborted) return reject(signal.reason);
          const envelope = parseEnvelope(stdout);
          if (envelope) return resolve(envelope);
          reject(
            error?.syscall?.startsWith("spawn")
              ? new HostScreenError(
                  options.platform === "win32"
                    ? SCREEN_DRIVER_BLOCKED_MESSAGE
                    : SCREEN_DRIVER_START_MESSAGE,
                )
              : (error ?? new Error("no envelope")),
          );
        },
      );
    });
  };
}

function parseEnvelope(stdout: string): AgentDesktopEnvelope | undefined {
  try {
    const value = JSON.parse(stdout) as AgentDesktopEnvelope;
    return typeof value?.ok === "boolean" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Windows and Linux screen control over agent-desktop's CLI (UI Automation on Windows, AT-SPI on
 * Linux, on X11 and Wayland alike). Every action is headless: it
 * never moves the pointer, types through the keyboard, or brings a window forward, so gestures
 * that only exist as physical input are refused with a way around them.
 */
export function createAgentDesktopHostScreen(options: AgentDesktopHostScreenOptions): HostScreen {
  const os = OS_NAME[options.platform];
  const full = options.fullControl;
  const wayland = full?.wayland;
  const close = new AbortController();
  // The latest snapshot per window: element numbers in actions refer to it.
  const snapshots = new Map<string, string>();
  // The latest screenshot per window: points in actions refer to it.
  const frames = new Map<string, Frame>();

  async function call(app: string, args: string[], signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const both = AbortSignal.any([signal, close.signal]);
    let envelope: AgentDesktopEnvelope;
    try {
      envelope = await options.run(args, both);
    } catch (error) {
      if (signal.aborted || error instanceof HostScreenError) throw error;
      throw new HostScreenError("Screen control stopped responding. Try again.");
    }
    if (envelope.ok) return envelope.data;
    const code = envelope.error?.code ?? "INTERNAL";
    const retry = envelope.error?.disposition?.retry;
    const message = refusal(os, app, code, envelope.error?.message);
    throw new AgentDesktopError(
      retry && retry !== "safe"
        ? `${message} It may have taken effect; check before repeating it.`
        : message,
      code,
      retry === "safe",
    );
  }

  async function listWindows(query: string, signal: AbortSignal): Promise<AgentDesktopWindow[]> {
    const windows = await call(query, ["list-windows"], signal);
    return Array.isArray(windows)
      ? (windows as AgentDesktopWindow[]).filter((window) => window?.id && window.app_name)
      : [];
  }

  /** Only the exact program the user approved, with or without .exe; a near name could be another app. */
  function named(windows: AgentDesktopWindow[], query: string) {
    const wanted = query.trim().toLowerCase();
    return windows.filter((window) => {
      const name = window.app_name.toLowerCase();
      return name === wanted || name === `${wanted}.exe`;
    });
  }

  function notOpen(windows: AgentDesktopWindow[], query: string) {
    const wanted = query.trim().toLowerCase();
    const near = [
      ...new Set(
        windows
          .map((window) => appName(window))
          .filter((name) => name.toLowerCase().includes(wanted)),
      ),
    ].slice(0, 3);
    return new HostScreenError(
      near.length
        ? `No open app is named exactly "${query}". Open apps with similar names: ${near.join(", ")}.`
        : `No app named "${query}" is open. Ask the user to open it, then try again.`,
    );
  }

  async function windowsWithin(query: string, ms: number, signal: AbortSignal) {
    const deadline = Date.now() + ms;
    for (;;) {
      const matching = named(await listWindows(query, signal), query);
      if (matching.length || Date.now() > deadline) return matching;
      await sleep(400, undefined, { signal });
    }
  }

  async function target(query: string, signal: AbortSignal): Promise<Target> {
    const windows = await listWindows(query, signal);
    let matching = named(windows, query);
    if (!matching.length) {
      // Windows launches programs it finds by bare name, like notepad; Linux also desktop entries.
      const launched = await call(query, ["launch", "--", query], signal).catch((error) => {
        if (!(error instanceof HostScreenError)) throw error;
      });
      if (!launched) throw notOpen(windows, query);
      matching = await windowsWithin(query, LAUNCH_WAIT_MS, signal);
    }
    if (matching.some((window) => window.pid === options.selfPid))
      throw new HostScreenError("Saygoru can't use its own window.");
    const usable = matching.filter(
      (window) => window.accessible !== false && window.visible !== false,
    );
    // The list runs front to back, so the first restored window is the one the user sees.
    const window = usable.find((window) => !window.minimized);
    const name = matching[0] ? appName(matching[0]) : query;
    if (!window)
      throw new HostScreenError(
        usable.length
          ? `${name} is minimized. Ask the user to restore its window, then try again.`
          : `${name} is open but shows no window. Ask the user to open one, then try again.`,
      );
    return {
      name,
      windowId: window.id,
      ...(window.title ? { title: window.title } : {}),
      focused: window.is_focused === true,
      ...(validBounds(window.bounds) ? { bounds: window.bounds } : {}),
    };
  }

  /**
   * The app's window, brought to the front under full control on X11 so real input reaches it.
   * Wayland lets no app raise another's window; input there checks the window is in front.
   */
  async function ready(query: string, signal: AbortSignal): Promise<Target> {
    const found = await target(query, signal);
    if (!full || wayland || found.focused) return found;
    // A window manager that refuses still leaves the app usable; input then checks the front.
    await call(found.name, ["focus-window", "--window-id", found.windowId], signal).catch(
      (error) => {
        if (!(error instanceof HostScreenError)) throw error;
      },
    );
    return target(query, signal);
  }

  async function rows(found: Target, signal: AbortSignal, query?: string) {
    const scope = ["--window-id", found.windowId, "--timeout-ms", OBSERVE_TIMEOUT_MS];
    const data = (await call(
      found.name,
      query
        ? ["find", ...scope, `--text=${query}`, "--limit", String(HOST_SCREEN_MAX_ELEMENTS)]
        : ["snapshot", ...scope, "--compact", "--max-depth", "40"],
      signal,
    )) as {
      snapshot_id?: string;
      complete?: boolean;
      tree?: AgentDesktopNode;
      matches?: AgentDesktopNode[];
      window?: { title?: string };
    } | null;
    const snapshot = typeof data?.snapshot_id === "string" ? data.snapshot_id : "";
    if (snapshot) snapshots.set(found.windowId, snapshot);
    else snapshots.delete(found.windowId);
    const lines: string[] = [];
    let truncated = data?.complete === false;
    const visit = (node: AgentDesktopNode, depth: number) => {
      if (lines.length >= HOST_SCREEN_MAX_ELEMENTS) {
        truncated = true;
        return;
      }
      lines.push(`${"  ".repeat(depth)}- ${row(node, snapshot)}`);
      if (node.subtree_truncated) truncated = true;
      for (const child of node.children ?? []) visit(child, depth + 1);
    };
    if (data?.tree) visit(data.tree, 0);
    for (const match of data?.matches ?? []) visit({ ...match, children: [] }, 0);
    return {
      tree: boundedHostScreenTree(lines.join("\n"), truncated),
      title: data?.window?.title || found.title,
    };
  }

  function shrink(png: Buffer, width: number, height: number) {
    return Math.max(width, height) > HOST_SCREEN_MAX_IMAGE_DIMENSION && options.fitImage
      ? options.fitImage(png, HOST_SCREEN_MAX_IMAGE_DIMENSION)
      : { png, width, height };
  }

  async function capture(found: Target, signal: AbortSignal) {
    if (wayland) {
      const desktop = await wayland.capture(signal);
      const fitted = shrink(desktop.png, desktop.width, desktop.height);
      if (fitted)
        frames.set(found.windowId, {
          kind: "desktop",
          width: fitted.width,
          height: fitted.height,
          scale: desktop.width / fitted.width,
        });
      return fitted;
    }
    const data = (await call(
      found.name,
      ["screenshot", "--window-id", found.windowId],
      signal,
    )) as {
      data?: string;
      format?: string;
      width?: number;
      height?: number;
    } | null;
    if (!data?.data || data.format !== "png" || !data.width || !data.height) return undefined;
    const fitted = shrink(Buffer.from(data.data, "base64"), data.width, data.height);
    if (fitted && found.bounds)
      frames.set(found.windowId, {
        kind: "window",
        width: fitted.width,
        height: fitted.height,
        bounds: found.bounds,
      });
    return fitted;
  }

  async function screenshot(found: Target, signal: AbortSignal) {
    frames.delete(found.windowId);
    const fitted = await capture(found, signal);
    return (
      fitted && {
        mimeType: "image/png" as const,
        data: fitted.png.toString("base64"),
        width: fitted.width,
        height: fitted.height,
      }
    );
  }

  async function observeTarget(
    found: Target,
    signal: AbortSignal,
    query?: string,
  ): Promise<HostScreenObservation> {
    const [{ tree, title }, image] = await Promise.all([
      rows(found, signal, query),
      // The tree is what bots act on; a window that refuses capture still has one.
      screenshot(found, signal).catch((error) => {
        if (!(error instanceof HostScreenError)) throw error;
      }),
    ]);
    return { app: found.name, ...(title ? { title } : {}), tree, ...(image ? { image } : {}) };
  }

  function ref(found: Target, element: number) {
    const snapshot = snapshots.get(found.windowId);
    if (!snapshot) throw new HostScreenError(`Observe ${found.name} before using element numbers.`);
    return `@${snapshot}:e${element}`;
  }

  async function perform(found: Target, action: HostScreenAction, signal: AbortSignal) {
    const run = (...args: string[]) => call(found.name, args, signal);
    switch (action.kind) {
      case "click":
        if (action.element === undefined)
          throw new HostScreenError(
            `On ${os}, click an element number; clicking a point would move the user's pointer.`,
          );
        if (action.double || action.button === "right")
          throw new HostScreenError(
            `On ${os}, double and right clicks would move the user's pointer. Click the element, or use set or menu instead.`,
          );
        await run("click", "--", ref(found, action.element));
        return;
      case "type":
        throw new HostScreenError(
          `On ${os}, type would take over the user's keyboard. Use set with the field's whole new text instead.`,
        );
      case "set": {
        const element = ref(found, action.element);
        try {
          await run("set-value", "--", element, action.value);
        } catch (error) {
          // A pop-up or list takes its choice by name rather than as a value.
          if (
            !(error instanceof AgentDesktopError) ||
            error.code !== "ACTION_NOT_SUPPORTED" ||
            !error.notDelivered
          )
            throw error;
          await run("select", "--", element, action.value);
        }
        return;
      }
      case "key": {
        if (action.element !== undefined)
          throw new HostScreenError(
            `On ${os}, keys go to whichever element has focus. Leave out element, or use set or click instead.`,
          );
        const key = action.key.length === 1 ? action.key.toLowerCase() : action.key;
        const modifiers = [...new Set((action.modifiers ?? []).map((name) => MODIFIERS[name]))];
        await run("press", "--window-id", found.windowId, "--", [...modifiers, key].join("+"));
        return;
      }
      case "scroll": {
        if (action.element === undefined && action.x !== undefined)
          throw new HostScreenError(
            `On ${os}, scroll an element number; scrolling at a point would move the user's pointer.`,
          );
        const area = await scrollable(found, action.element, signal);
        await run(
          "scroll",
          "--direction",
          action.direction,
          "--amount",
          String(action.amount ?? 3),
          "--",
          area,
        );
        return;
      }
      case "menu": {
        const [top, ...items] = action.path;
        const scope = ["--window-id", found.windowId];
        let item = await first(run, [
          "find",
          ...scope,
          "--role",
          "menuitem",
          `--name=${top}`,
          "--exact",
        ]);
        for (const name of items) {
          if (!item) break;
          await run("click", "--", item);
          item = await first(run, [
            "find",
            ...scope,
            "--surface",
            "menu",
            `--name=${name}`,
            "--exact",
          ]);
        }
        if (!item)
          throw new HostScreenError(`${found.name} has no menu item ${action.path.join(" > ")}.`);
        await run("click", "--", item);
        return;
      }
      case "wait":
        await sleep(action.ms, undefined, { signal });
        return;
    }
  }

  /** A point of the latest screenshot, in the screen coordinates real input takes. */
  function point(found: Target, x: number, y: number) {
    const frame = frames.get(found.windowId);
    if (!frame) throw new HostScreenError(`Observe ${found.name} again before clicking a point.`);
    if (x > frame.width || y > frame.height)
      throw new HostScreenError("That point is outside the screenshot.");
    if (frame.kind === "desktop") return { x: x * frame.scale, y: y * frame.scale };
    return {
      x: Math.round(frame.bounds.x + (x * frame.bounds.width) / frame.width),
      y: Math.round(frame.bounds.y + (y * frame.bounds.height) / frame.height),
    };
  }

  /** Real input goes to the front window, which must be the app the user approved. */
  function inFront(found: Target) {
    if (!found.focused)
      throw new HostScreenError(
        `${found.name} isn't the front window, so input would reach another app. Ask the user to switch to it, or use element numbers.`,
      );
  }

  async function scrollable(found: Target, element: number | undefined, signal: AbortSignal) {
    const area =
      element !== undefined
        ? ref(found, element)
        : await first(
            (...args) => call(found.name, args, signal),
            ["find", "--window-id", found.windowId, "--role", "scrollarea"],
          );
    if (!area) throw new HostScreenError(`Nothing in ${found.name} scrolls.`);
    return area;
  }

  /** Full control: real clicks, typing and wheel at points as well as elements. */
  async function performFull(found: Target, action: HostScreenAction, signal: AbortSignal) {
    const run = (...args: string[]) => call(found.name, args, signal);
    // Physical input is agent-desktop's on X11; on Wayland it comes from the portal instead.
    const headed = (...args: string[]) => run(...(wayland ? args : ["--headed", ...args]));
    switch (action.kind) {
      case "click": {
        const button = action.button ?? "left";
        const count = action.double ? 2 : 1;
        if (action.element !== undefined) {
          const element = ref(found, action.element);
          if (button === "right") await headed("right-click", "--", element);
          else if (count === 1) await headed("click", "--", element);
          else if (wayland)
            throw new HostScreenError(
              "On Wayland, double-click a point in the screenshot rather than an element.",
            );
          else await headed("double-click", "--", element);
          return;
        }
        if (action.x === undefined || action.y === undefined)
          throw new HostScreenError("Click an element number or an x,y point.");
        const at = point(found, action.x, action.y);
        if (wayland) {
          inFront(found);
          return wayland.click(at.x, at.y, { button, count }, signal);
        }
        await headed(
          "mouse-click",
          `--xy=${at.x},${at.y}`,
          "--button",
          button,
          "--count",
          String(count),
        );
        return;
      }
      case "type": {
        if (action.element === undefined && wayland) {
          inFront(found);
          return wayland.type(action.text, signal);
        }
        const element =
          action.element !== undefined
            ? ref(found, action.element)
            : await first(run, ["find", "--window-id", found.windowId, "--state", "focused"]);
        if (!element)
          throw new HostScreenError(
            `Nothing in ${found.name} has keyboard focus. Click the field first, or type into its element number.`,
          );
        await headed("type", "--", element, action.text);
        return;
      }
      case "key": {
        if (action.element !== undefined)
          throw new HostScreenError(
            "Keys go to whichever element has focus. Click the element first, then press keys.",
          );
        const key = action.key.length === 1 ? action.key.toLowerCase() : action.key;
        const modifiers = [...new Set((action.modifiers ?? []).map((name) => MODIFIERS[name]))];
        if (wayland) {
          inFront(found);
          return wayland.press(key, modifiers, signal);
        }
        await headed("press", "--window-id", found.windowId, "--", [...modifiers, key].join("+"));
        return;
      }
      case "scroll": {
        const amount = action.amount ?? 3;
        // Wheel steps, positive down and right.
        const dy = action.direction === "up" ? -amount : action.direction === "down" ? amount : 0;
        const dx =
          action.direction === "left" ? -amount : action.direction === "right" ? amount : 0;
        if (action.element === undefined && action.x !== undefined && action.y !== undefined) {
          const at = point(found, action.x, action.y);
          if (wayland) {
            inFront(found);
            return wayland.scroll(at.x, at.y, { dx, dy }, signal);
          }
          // agent-desktop's wheel counts lines positive up.
          await headed(
            "mouse-wheel",
            "--x",
            String(at.x),
            "--y",
            String(at.y),
            `--dy=${-dy}`,
            `--dx=${dx}`,
          );
          return;
        }
        if (wayland)
          throw new HostScreenError("On Wayland, scroll at an x,y point in the screenshot.");
        await headed(
          "scroll",
          "--direction",
          action.direction,
          "--amount",
          String(amount),
          "--",
          await scrollable(found, action.element, signal),
        );
        return;
      }
      default:
        return perform(found, action, signal);
    }
  }

  const find = (app: string, signal: AbortSignal) =>
    full ? ready(app, signal) : target(app, signal);
  const act = full ? performFull : perform;

  return {
    async observe(scope, app, observeOptions) {
      return observeTarget(await find(app, scope.signal), scope.signal, observeOptions?.query);
    },
    act(scope, app, actions) {
      // Find the window again each time: the last action may have closed it or opened another.
      return actThenObserve(
        scope.signal,
        actions,
        async (action) => act(await find(app, scope.signal), action, scope.signal),
        async () => observeTarget(await find(app, scope.signal), scope.signal),
      );
    },
    async close() {
      close.abort();
      await wayland?.close();
    },
  };
}

/** The first match's element, or undefined when nothing matches. */
async function first(run: (...args: string[]) => Promise<unknown>, args: string[]) {
  const data = (await run(...args, "--first")) as { match?: AgentDesktopNode | null } | null;
  return data?.match?.ref_id;
}

function appName(window: AgentDesktopWindow) {
  return window.app_name.replace(/\.exe$/i, "");
}

function row(node: AgentDesktopNode, snapshot: string) {
  const match = node.ref_id ? REF.exec(node.ref_id) : null;
  const parts = [
    ...(match && match[1] === snapshot ? [`[${match[2]}]`] : []),
    node.role || "element",
    ...(node.name ? [JSON.stringify(node.name)] : []),
    ...(node.value && node.value !== node.name ? [`= ${JSON.stringify(node.value)}`] : []),
    ...(node.states?.length ? [`(${node.states.join(", ")})`] : []),
  ];
  return parts.join(" ");
}

/** What a refused command means for the bot, without the CLI's internals or file paths. */
function refusal(os: string, app: string, code: string, message: string | undefined) {
  switch (code) {
    case "STALE_REF":
    case "SNAPSHOT_NOT_FOUND":
    case "ELEMENT_NOT_FOUND":
    case "AMBIGUOUS_TARGET":
      return `${app} changed since the last observation. Observe it again and use the new element numbers.`;
    case "POLICY_DENIED":
      return `${os} won't send that to ${app} without taking over the user's pointer or keyboard. Use click, set, or menu instead.`;
    case "PERM_DENIED":
      return os === "Windows"
        ? `Windows doesn't let Saygoru use ${app}, usually because it runs as administrator.`
        : `${os} doesn't let Saygoru use ${app}.`;
    // On Linux this is the session or accessibility bus being unreachable.
    case "PLATFORM_NOT_SUPPORTED":
      return os === "Linux" ? SCREEN_ACCESSIBILITY_MESSAGE : "Screen control failed. Try again.";
    case "APP_UNRESPONSIVE":
      return `${app} is not responding.`;
    case "TIMEOUT":
      return `${app} didn't respond in time. The element may be disabled or still loading.`;
    case "APP_NOT_FOUND":
    case "WINDOW_NOT_FOUND":
      return `${app}'s window closed.`;
    case "ACTION_FAILED":
    case "ACTION_NOT_SUPPORTED":
    case "INVALID_ARGS":
      return message || "That element can't do that.";
    default:
      return "Screen control failed. Try again.";
  }
}

function validBounds(bounds: Bounds | undefined): bounds is Bounds {
  return (
    !!bounds &&
    [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    bounds.width > 0 &&
    bounds.height > 0
  );
}
