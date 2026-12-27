import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { WaylandInput, WaylandModifier } from "@saygoru/adapters/agent-desktop-host-screen";
import { HostScreenError } from "@saygoru/adapters/host-screen";
import type * as DBus from "dbus-native";
import type { MessageBus } from "dbus-native";

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const REQUEST = "org.freedesktop.portal.Request";
const SESSION = "org.freedesktop.portal.Session";
const REMOTE_DESKTOP = "org.freedesktop.portal.RemoteDesktop";
const SCREEN_CAST = "org.freedesktop.portal.ScreenCast";
const SCREENSHOT = "org.freedesktop.portal.Screenshot";

const KEYBOARD_AND_POINTER = 1 | 2;
const MONITORS = 1;
/** Keep the grant until the user revokes it, so the prompt appears once. */
const PERSIST_UNTIL_REVOKED = 2;
const BUTTONS = { left: 0x110, right: 0x111 } as const;
const PRESSED = 1;
const RELEASED = 0;
const CLICK_GAP_MS = 40;

export const WAYLAND_DECLINED_MESSAGE =
  "The user didn't allow screen control in their desktop's prompt. Ask them to allow it, then try again.";
export const WAYLAND_UNAVAILABLE_MESSAGE =
  "This desktop doesn't offer remote control to apps. Use element numbers instead.";

const KEYSYMS: Record<string, number> = {
  return: 0xff0d,
  enter: 0xff0d,
  tab: 0xff09,
  escape: 0xff1b,
  esc: 0xff1b,
  backspace: 0xff08,
  delete: 0xffff,
  insert: 0xff63,
  space: 0x20,
  home: 0xff50,
  end: 0xff57,
  pageup: 0xff55,
  pagedown: 0xff56,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0xffbe + i])),
};
const MODIFIER_KEYSYMS: Record<WaylandModifier, number> = {
  ctrl: 0xffe3,
  shift: 0xffe1,
  alt: 0xffe9,
  super: 0xffeb,
};

/** The X keysym for one character: Latin-1 maps to itself, the rest to its Unicode keysym. */
export function keysymForCharacter(character: string): number {
  if (character === "\n") return KEYSYMS.return!;
  if (character === "\t") return KEYSYMS.tab!;
  const code = character.codePointAt(0) ?? 0;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  return 0x0100_0000 + code;
}

export function keysymForKey(key: string): number | undefined {
  const named = KEYSYMS[key.toLowerCase()];
  if (named !== undefined) return named;
  return [...key].length === 1 ? keysymForCharacter(key) : undefined;
}

interface Stream {
  node: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Session {
  bus: MessageBus;
  handle: string;
  streams: Stream[];
  closed: boolean;
}

/** The desktop's logical layout as one rectangle around every monitor the user shared. */
function layout(streams: Stream[]) {
  const left = Math.min(...streams.map((s) => s.x));
  const top = Math.min(...streams.map((s) => s.y));
  const right = Math.max(...streams.map((s) => s.x + s.width));
  const bottom = Math.max(...streams.map((s) => s.y + s.height));
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Maps a pixel of a whole-desktop screenshot to the monitor stream it lies on, in that stream's
 * own logical coordinates, which is what absolute pointer motion takes. Screenshots are in
 * physical pixels, so the scale is read from the image against the logical layout.
 */
export function streamPoint(streams: Stream[], imageWidth: number, x: number, y: number) {
  if (!streams.length || imageWidth <= 0) return undefined;
  const area = layout(streams);
  const scale = imageWidth / area.width;
  const lx = area.left + x / scale;
  const ly = area.top + y / scale;
  const stream = streams.find(
    (s) => lx >= s.x && lx < s.x + s.width && ly >= s.y && ly < s.y + s.height,
  );
  return stream && { node: stream.node, x: lx - stream.x, y: ly - stream.y };
}

function pngSize(png: Buffer) {
  // The IHDR chunk always comes first: width and height are big-endian at 16 and 20.
  if (png.length < 24 || png.readUInt32BE(12) !== 0x49484452) return undefined;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function readStreams(value: unknown): Stream[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!Array.isArray(entry)) return [];
    const [node, props] = entry as [unknown, Record<string, unknown> | undefined];
    const position = Array.isArray(props?.position) ? props.position : [0, 0];
    const size = Array.isArray(props?.size) ? props.size : undefined;
    if (typeof node !== "number" || !size) return [];
    const [x, y] = position.map(Number);
    const [width, height] = size.map(Number);
    if (![x, y, width, height].every(Number.isFinite) || !width || !height) return [];
    return [{ node, x: x!, y: y!, width: width!, height: height! }];
  });
}

/**
 * Real pointer and keyboard input on a Wayland desktop, through the RemoteDesktop and Screenshot
 * portals that GNOME, KDE and other desktops implement. The first use asks the user once; the
 * grant is kept until they revoke it, so later runs reconnect without a prompt.
 */
export function createWaylandInput(options: {
  /** The D-Bus client, loaded only once a Wayland desktop first needs it. */
  load: () => Promise<typeof DBus>;
  /** The bus to open; the user's session bus when absent. */
  busAddress?: string;
  restoreToken: { read(): Promise<string | null>; write(token: string): Promise<void> };
}): WaylandInput {
  let dbus: typeof DBus | undefined;
  const variant = <T>(signature: string, value: T) => new dbus!.Variant(signature, value);
  let current: Promise<Session> | undefined;
  let lastCapture: { width: number } | undefined;

  async function request(
    bus: MessageBus,
    iface: string,
    member: string,
    signature: string,
    args: (token: string) => unknown[],
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const token = `saygoru${randomBytes(8).toString("hex")}`;
    const sender = (bus.name ?? "").replace(/^:/, "").replace(/\./g, "_");
    const path = `${PORTAL_PATH}/request/${sender}/${token}`;
    const subscription = await bus.watch(
      `type='signal',interface='${REQUEST}',member='Response',path='${path}'`,
    );
    const key = bus.mangle(path, REQUEST, "Response");
    let listener: ((body: unknown[]) => void) | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const response = new Promise<unknown[]>((resolve, reject) => {
        listener = resolve;
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        bus.signals.on(key, listener);
      });
      await bus.invoke(
        {
          destination: PORTAL,
          path: PORTAL_PATH,
          interface: iface,
          member,
          signature,
          body: args(token),
        },
        { signal },
      );
      const [code, results] = await response;
      if (code === 1) throw new HostScreenError(WAYLAND_DECLINED_MESSAGE);
      if (code !== 0) throw new HostScreenError(WAYLAND_UNAVAILABLE_MESSAGE);
      return (results ?? {}) as Record<string, unknown>;
    } finally {
      if (listener) bus.signals.off(key, listener);
      if (onAbort) signal.removeEventListener("abort", onAbort);
      await subscription.remove().catch(() => undefined);
    }
  }

  async function open(signal: AbortSignal): Promise<Session> {
    dbus ??= await options.load();
    const bus = dbus.sessionBus(options.busAddress ? { busAddress: options.busAddress } : {});
    try {
      // The reply comes after Hello's, so the unique name is known from here on.
      await bus.invokeDbus({ member: "GetId" }, { signal });
      const created = await request(
        bus,
        REMOTE_DESKTOP,
        "CreateSession",
        "a{sv}",
        (token) => [
          {
            handle_token: variant("s", token),
            session_handle_token: variant("s", `saygoru${randomBytes(8).toString("hex")}`),
          },
        ],
        signal,
      );
      const handle = created.session_handle;
      if (typeof handle !== "string") throw new HostScreenError(WAYLAND_UNAVAILABLE_MESSAGE);
      const saved = await options.restoreToken.read().catch(() => null);
      await request(
        bus,
        REMOTE_DESKTOP,
        "SelectDevices",
        "oa{sv}",
        (token) => [
          handle,
          {
            handle_token: variant("s", token),
            types: variant("u", KEYBOARD_AND_POINTER),
            persist_mode: variant("u", PERSIST_UNTIL_REVOKED),
            ...(saved ? { restore_token: variant("s", saved) } : {}),
          },
        ],
        signal,
      );
      // Absolute pointer motion is relative to a shared monitor, so the session also casts them.
      await request(
        bus,
        SCREEN_CAST,
        "SelectSources",
        "oa{sv}",
        (token) => [
          handle,
          {
            handle_token: variant("s", token),
            types: variant("u", MONITORS),
            multiple: variant("b", true),
          },
        ],
        signal,
      );
      const started = await request(
        bus,
        REMOTE_DESKTOP,
        "Start",
        "osa{sv}",
        (token) => [handle, "", { handle_token: variant("s", token) }],
        signal,
      );
      const devices = Number(started.devices ?? 0);
      const streams = readStreams(started.streams);
      if ((devices & KEYBOARD_AND_POINTER) !== KEYBOARD_AND_POINTER || !streams.length)
        throw new HostScreenError(WAYLAND_UNAVAILABLE_MESSAGE);
      if (typeof started.restore_token === "string")
        await options.restoreToken.write(started.restore_token).catch(() => undefined);
      const session: Session = { bus, handle, streams, closed: false };
      const ended = () => {
        session.closed = true;
      };
      await bus.addMatch(`type='signal',interface='${SESSION}',member='Closed',path='${handle}'`);
      bus.signals.on(bus.mangle(handle, SESSION, "Closed"), ended);
      bus.connection.on("end", ended);
      return session;
    } catch (error) {
      await bus.close().catch(() => undefined);
      if (error instanceof HostScreenError || signal.aborted) throw error;
      // No portal, or one without RemoteDesktop, answers with a D-Bus error.
      throw new HostScreenError(WAYLAND_UNAVAILABLE_MESSAGE);
    }
  }

  async function session(signal: AbortSignal): Promise<Session> {
    const existing = current && (await current.catch(() => undefined));
    if (existing && !existing.closed) return existing;
    const opening = open(signal);
    current = opening;
    opening.catch(() => {
      if (current === opening) current = undefined;
    });
    return opening;
  }

  async function notify(member: string, signature: string, args: unknown[], signal: AbortSignal) {
    const { bus, handle } = await session(signal);
    await bus.invoke(
      {
        destination: PORTAL,
        path: PORTAL_PATH,
        interface: REMOTE_DESKTOP,
        member,
        signature,
        body: [handle, {}, ...args],
      },
      { signal },
    );
  }

  async function moveTo(x: number, y: number, signal: AbortSignal) {
    const { streams } = await session(signal);
    if (!lastCapture) throw new HostScreenError("Observe the app before using screen points.");
    const point = streamPoint(streams, lastCapture.width, x, y);
    if (!point) throw new HostScreenError("That point is outside the screen.");
    await notify(
      "NotifyPointerMotionAbsolute",
      "oa{sv}udd",
      [point.node, point.x, point.y],
      signal,
    );
  }

  async function key(keysym: number, state: number, signal: AbortSignal) {
    await notify("NotifyKeyboardKeysym", "oa{sv}iu", [keysym, state], signal);
  }

  return {
    async capture(signal) {
      const { bus } = await session(signal);
      const results = await request(
        bus,
        SCREENSHOT,
        "Screenshot",
        "sa{sv}",
        (token) => ["", { handle_token: variant("s", token), interactive: variant("b", false) }],
        signal,
      );
      const uri = results.uri;
      if (typeof uri !== "string" || !uri.startsWith("file://"))
        throw new HostScreenError("The desktop didn't return a screenshot.");
      const file = fileURLToPath(uri);
      try {
        const png = await readFile(file);
        const size = pngSize(png);
        if (!size) throw new HostScreenError("The desktop didn't return a screenshot.");
        lastCapture = { width: size.width };
        return { png, ...size };
      } finally {
        // The portal saves each screenshot into the user's pictures; this one was only for the bot.
        await rm(file, { force: true }).catch(() => undefined);
      }
    },
    async click(x, y, { button, count }, signal) {
      await moveTo(x, y, signal);
      for (let i = 0; i < count; i += 1) {
        if (i) await sleep(CLICK_GAP_MS, undefined, { signal });
        await notify("NotifyPointerButton", "oa{sv}iu", [BUTTONS[button], PRESSED], signal);
        await notify("NotifyPointerButton", "oa{sv}iu", [BUTTONS[button], RELEASED], signal);
      }
    },
    async scroll(x, y, { dx, dy }, signal) {
      await moveTo(x, y, signal);
      if (dy) await notify("NotifyPointerAxisDiscrete", "oa{sv}ui", [0, dy], signal);
      if (dx) await notify("NotifyPointerAxisDiscrete", "oa{sv}ui", [1, dx], signal);
    },
    async type(text, signal) {
      for (const character of text) {
        const keysym = keysymForCharacter(character);
        await key(keysym, PRESSED, signal);
        await key(keysym, RELEASED, signal);
      }
    },
    async press(name, modifiers, signal) {
      const keysym = keysymForKey(name);
      if (keysym === undefined) throw new HostScreenError(`Unknown key "${name}".`);
      const held = [...new Set(modifiers)].map((modifier) => MODIFIER_KEYSYMS[modifier]);
      for (const modifier of held) await key(modifier, PRESSED, signal);
      try {
        await key(keysym, PRESSED, signal);
        await key(keysym, RELEASED, signal);
      } finally {
        // Release held modifiers even when a press failed, so none stays stuck down.
        for (const modifier of held.reverse())
          await key(modifier, RELEASED, AbortSignal.timeout(2_000)).catch(() => undefined);
      }
    },
    async close() {
      const open = current && (await current.catch(() => undefined));
      current = undefined;
      if (!open) return;
      await open.bus
        .invoke({ destination: PORTAL, path: open.handle, interface: SESSION, member: "Close" })
        .catch(() => undefined);
      await open.bus.close().catch(() => undefined);
    },
  };
}
