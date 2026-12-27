import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DBusBroker, MessageBus } from "dbus-native";
import * as dbus from "dbus-native";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createWaylandInput,
  keysymForCharacter,
  keysymForKey,
  streamPoint,
  WAYLAND_DECLINED_MESSAGE,
  WAYLAND_UNAVAILABLE_MESSAGE,
} from "./wayland-input.js";

const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const signal = new AbortController().signal;

/** A PNG's signature and IHDR chunk: all the screenshot reader looks at. */
function png(width: number, height: number) {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

/**
 * The parts of xdg-desktop-portal this uses, over a real D-Bus connection: each request answers
 * with its Request path and then a Response signal, as the portal does.
 */
async function fakePortal(address: string, dir: string, answer = 0) {
  const bus = dbus.sessionBus({ busAddress: address });
  await bus.requestName("org.freedesktop.portal.Desktop", 0);
  const calls: { member: string; args: Record<string, unknown> }[] = [];
  let shots = 0;
  const respond = (sender: string, token: string, results: Record<string, unknown>) => {
    const request = `${PORTAL_PATH}/request/${sender.slice(1).replace(/\./g, "_")}/${token}`;
    setImmediate(() =>
      bus.sendSignal(request, "org.freedesktop.portal.Request", "Response", "ua{sv}", [
        answer,
        results,
      ]),
    );
    return request;
  };
  const record =
    (
      member: string,
      results: (args: Record<string, any>, sender: string) => Record<string, unknown>,
    ) =>
    (args: Record<string, any>, { sender }: { sender?: string }) => {
      calls.push({ member, args });
      const options = args.options ?? {};
      return respond(sender!, options.handle_token, results(args, sender!));
    };
  const notify = (member: string) => (args: Record<string, unknown>) => {
    calls.push({ member, args });
    return null;
  };
  const session = { session_handle: "o", options: "a{sv}" };
  await bus.export(
    PORTAL_PATH,
    dbus.defineInterface({
      name: "org.freedesktop.portal.RemoteDesktop",
      methods: {
        CreateSession: {
          in: { options: "a{sv}" },
          out: { handle: "o" },
          handler: record("CreateSession", (args, sender) => ({
            session_handle: new dbus.Variant(
              "s",
              `${PORTAL_PATH}/session/${sender.slice(1).replace(/\./g, "_")}/${args.options.session_handle_token}`,
            ),
          })),
        },
        SelectDevices: {
          in: session,
          out: { handle: "o" },
          handler: record("SelectDevices", () => ({})),
        },
        Start: {
          in: { session_handle: "o", parent_window: "s", options: "a{sv}" },
          out: { handle: "o" },
          handler: record("Start", () => ({
            devices: new dbus.Variant("u", 3),
            restore_token: new dbus.Variant("s", "token-placeholder"),
            streams: new dbus.Variant("a(ua{sv})", [
              [
                47,
                {
                  position: new dbus.Variant("(ii)", [0, 0]),
                  size: new dbus.Variant("(ii)", [1568, 980]),
                },
              ],
            ]),
          })),
        },
        NotifyPointerMotionAbsolute: {
          in: { session_handle: "o", options: "a{sv}", stream: "u", x: "d", y: "d" },
          handler: notify("NotifyPointerMotionAbsolute"),
        },
        NotifyPointerButton: {
          in: { session_handle: "o", options: "a{sv}", button: "i", state: "u" },
          handler: notify("NotifyPointerButton"),
        },
        NotifyPointerAxisDiscrete: {
          in: { session_handle: "o", options: "a{sv}", axis: "u", steps: "i" },
          handler: notify("NotifyPointerAxisDiscrete"),
        },
        NotifyKeyboardKeysym: {
          in: { session_handle: "o", options: "a{sv}", keysym: "i", state: "u" },
          handler: notify("NotifyKeyboardKeysym"),
        },
      },
    }),
  );
  await bus.export(
    PORTAL_PATH,
    dbus.defineInterface({
      name: "org.freedesktop.portal.ScreenCast",
      methods: {
        SelectSources: {
          in: session,
          out: { handle: "o" },
          handler: record("SelectSources", () => ({})),
        },
      },
    }),
  );
  await bus.export(
    PORTAL_PATH,
    dbus.defineInterface({
      name: "org.freedesktop.portal.Screenshot",
      methods: {
        Screenshot: {
          in: { parent_window: "s", options: "a{sv}" },
          out: { handle: "o" },
          handler: (args: Record<string, any>, context: { sender?: string }) => {
            const file = path.join(dir, `Screenshot-${++shots}.png`);
            calls.push({ member: "Screenshot", args });
            return writeFile(file, png(3136, 1960)).then(() =>
              respond(context.sender!, args.options.handle_token, {
                uri: new dbus.Variant("s", pathToFileURL(file).href),
              }),
            );
          },
        },
      },
    }),
  );
  const sent = (member: string) =>
    calls.filter((call) => call.member === member).map(({ args }) => args);
  return { bus, calls, sent };
}

describe("Wayland portal input", () => {
  let dir: string;
  let broker: DBusBroker;
  let address: string;
  const buses: MessageBus[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "saygoru-portal-"));
    broker = dbus.createBroker();
    address = await new Promise<string>((resolve, reject) =>
      broker.listen({ socket: path.join(dir, "bus") }, (error, value) =>
        error ? reject(error) : resolve(value),
      ),
    );
  });

  afterEach(async () => {
    await Promise.all(buses.splice(0).map((bus) => bus.close()));
    await new Promise<void>((resolve) => broker.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  function input(saved: string | null = null) {
    const written: string[] = [];
    const wayland = createWaylandInput({
      load: async () => dbus,
      busAddress: address,
      restoreToken: { read: async () => saved, write: async (token) => void written.push(token) },
    });
    return { wayland, written };
  }

  it("asks once, then shows the desktop and drives the real pointer and keyboard", async () => {
    const portal = await fakePortal(address, dir);
    buses.push(portal.bus);
    const { wayland, written } = input();

    const shot = await wayland.capture(signal);
    expect(shot).toMatchObject({ width: 3136, height: 1960 });
    // The portal saves screenshots into the user's pictures; the bot's are removed.
    expect(existsSync(path.join(dir, "Screenshot-1.png"))).toBe(false);
    expect(written).toEqual(["token-placeholder"]);
    expect(portal.sent("SelectDevices")[0]!.options).toEqual(
      expect.objectContaining({ types: 3, persist_mode: 2 }),
    );
    expect(portal.sent("SelectSources")[0]!.options).toEqual(
      expect.objectContaining({ types: 1, multiple: true }),
    );

    await wayland.click(200, 100, { button: "left", count: 2 }, signal);
    await wayland.scroll(0, 0, { dx: 0, dy: 3 }, signal);
    await wayland.type("Hé", signal);
    await wayland.press("s", ["ctrl"], signal);
    await wayland.close();

    // Physical pixels at scale 2 land on the stream's logical point.
    expect(
      portal.sent("NotifyPointerMotionAbsolute").map(({ stream, x, y }) => [stream, x, y]),
    ).toEqual([
      [47, 100, 50],
      [47, 0, 0],
    ]);
    expect(portal.sent("NotifyPointerButton").map(({ button, state }) => [button, state])).toEqual([
      [0x110, 1],
      [0x110, 0],
      [0x110, 1],
      [0x110, 0],
    ]);
    expect(
      portal.sent("NotifyPointerAxisDiscrete").map(({ axis, steps }) => [axis, steps]),
    ).toEqual([[0, 3]]);
    expect(portal.sent("NotifyKeyboardKeysym").map(({ keysym, state }) => [keysym, state])).toEqual(
      [
        [0x48, 1],
        [0x48, 0],
        [0xe9, 1],
        [0xe9, 0],
        [0xffe3, 1],
        [0x73, 1],
        [0x73, 0],
        [0xffe3, 0],
      ],
    );
    // One session served every call.
    expect(portal.sent("Start")).toHaveLength(1);
  });

  it("reconnects with the saved grant instead of asking again", async () => {
    const portal = await fakePortal(address, dir);
    buses.push(portal.bus);
    const { wayland } = input("token-placeholder");
    await wayland.capture(signal);
    await wayland.close();
    expect(portal.sent("SelectDevices")[0]!.options).toEqual(
      expect.objectContaining({ restore_token: "token-placeholder" }),
    );
  });

  it("tells the bot when the user declines the prompt", async () => {
    const portal = await fakePortal(address, dir, 1);
    buses.push(portal.bus);
    const { wayland } = input();
    await expect(wayland.capture(signal)).rejects.toThrow(WAYLAND_DECLINED_MESSAGE);
  });

  it("says the desktop offers no remote control when there is no portal", async () => {
    const { wayland } = input();
    await expect(wayland.click(1, 1, { button: "left", count: 1 }, signal)).rejects.toThrow(
      WAYLAND_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("Wayland points and keys", () => {
  it("maps a desktop pixel onto the monitor it lies on", () => {
    const streams = [
      { node: 1, x: 0, y: 0, width: 1920, height: 1080 },
      { node: 2, x: 1920, y: 0, width: 1280, height: 1024 },
    ];
    expect(streamPoint(streams, 3200, 2000, 100)).toEqual({ node: 2, x: 80, y: 100 });
    expect(streamPoint(streams, 6400, 200, 100)).toEqual({ node: 1, x: 100, y: 50 });
    // Below the shorter monitor is outside every screen.
    expect(streamPoint(streams, 3200, 2000, 1050)).toBeUndefined();
  });

  it("names keys and characters as keysyms", () => {
    expect(keysymForKey("Return")).toBe(0xff0d);
    expect(keysymForKey("f12")).toBe(0xffc9);
    expect(keysymForKey("a")).toBe(0x61);
    expect(keysymForKey("nope")).toBeUndefined();
    expect(keysymForCharacter("€")).toBe(0x0100_20ac);
    expect(keysymForCharacter("\n")).toBe(0xff0d);
  });
});
