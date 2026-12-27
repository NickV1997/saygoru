import { describe, expect, it, vi } from "vitest";
import type {
  AgentDesktopEnvelope,
  AgentDesktopHostScreenOptions,
  WaylandInput,
} from "./agent-desktop-host-screen.js";
import {
  agentDesktopCli,
  agentDesktopEnvironment,
  createAgentDesktopHostScreen,
  SCREEN_ACCESSIBILITY_MESSAGE,
  SCREEN_DRIVER_BLOCKED_MESSAGE,
} from "./agent-desktop-host-screen.js";
import { HOST_SCREEN_MAX_ELEMENTS, HostScreenError } from "./host-screen.js";

const scope = { botId: "bot-1", signal: new AbortController().signal };
const notepad = [
  { id: "w-7", title: "Find", app_name: "notepad.exe", pid: 41, minimized: true },
  { id: "w-8", title: "Untitled - Notepad", app_name: "notepad.exe", pid: 41 },
  { id: "w-9", title: "Saygoru", app_name: "Saygoru.exe", pid: 99 },
  { id: "w-10", title: "Notes", app_name: "notes-sync.exe", pid: 50 },
];
const snapshot = {
  snapshot_id: "s0000000a",
  complete: true,
  window: { id: "w-8", title: "Untitled - Notepad" },
  tree: {
    role: "window",
    name: "Untitled - Notepad",
    children: [
      { ref_id: "@s0000000a:e1", role: "textfield", name: "Text editor", value: "Hi" },
      { ref_id: "@s0000000a:e2", role: "menuitem", name: "File", states: ["collapsed"] },
      { role: "statictext", name: "Ln 1, Col 1" },
    ],
  },
};
const screenshot = { data: "iVBORw0KGgo=", format: "png", width: 880, height: 448 };

type Handler = (args: readonly string[]) => AgentDesktopEnvelope;
const ok = (data: unknown): AgentDesktopEnvelope => ({ ok: true, data });
const refused = (code: string, retry = "safe", message?: string): AgentDesktopEnvelope => ({
  ok: false,
  error: { code, ...(message ? { message } : {}), disposition: { retry } },
});

/** A CLI that answers each command from `handlers` and records every call. */
function cli(
  handlers: Record<string, Handler> = {},
  platform: "win32" | "linux" = "win32",
  extra: Partial<AgentDesktopHostScreenOptions> = {},
) {
  const calls: string[][] = [];
  const all: Record<string, Handler> = {
    "list-windows": () => ok(notepad),
    snapshot: () => ok(snapshot),
    screenshot: () => ok(screenshot),
    ...handlers,
  };
  const run = vi.fn(async (args: readonly string[]) => {
    calls.push([...args]);
    const command = args[0] === "--headed" ? args[1] : args[0];
    return all[command!]?.(args) ?? ok({ disposition: { delivery: "delivered_unverified" } });
  });
  const screen = createAgentDesktopHostScreen({ platform, run, selfPid: 99, ...extra });
  const acted = () =>
    calls.filter(([name]) => !["list-windows", "snapshot", "screenshot"].includes(name!));
  return { screen, calls, run, acted };
}

describe("agent-desktop host screen", () => {
  it("observes the app's front restored window as numbered rows and a screenshot", async () => {
    const { screen, calls } = cli();
    await expect(screen.observe(scope, "Notepad")).resolves.toEqual({
      app: "notepad",
      title: "Untitled - Notepad",
      tree: [
        '- window "Untitled - Notepad"',
        '  - [1] textfield "Text editor" = "Hi"',
        '  - [2] menuitem "File" (collapsed)',
        '  - statictext "Ln 1, Col 1"',
      ].join("\n"),
      image: { mimeType: "image/png", data: "iVBORw0KGgo=", width: 880, height: 448 },
    });
    expect(calls).toContainEqual(
      expect.arrayContaining(["snapshot", "--window-id", "w-8", "--compact"]),
    );
    expect(calls).toContainEqual(["screenshot", "--window-id", "w-8"]);
  });

  it("narrows rows to a query without letting it read as a flag", async () => {
    const { screen, calls } = cli({
      find: () =>
        ok({
          snapshot_id: "s0000000b",
          matches: [{ ref_id: "@s0000000b:e4", role: "button", name: "Save" }],
        }),
    });
    const observed = await screen.observe(scope, "notepad.exe", { query: "--save" });
    expect(observed.tree).toBe('- [4] button "Save"');
    expect(calls).toContainEqual(expect.arrayContaining(["find", "--text=--save"]));
  });

  it("drives only the exact program named, never a near match or itself", async () => {
    const { screen, calls } = cli({ launch: () => refused("APP_NOT_FOUND") });
    await expect(screen.observe(scope, "Photoshop")).rejects.toThrow(
      'No app named "Photoshop" is open. Ask the user to open it, then try again.',
    );
    await expect(screen.observe(scope, "note")).rejects.toThrow(
      'No open app is named exactly "note". Open apps with similar names: notepad, notes-sync.',
    );
    await expect(screen.observe(scope, "saygoru")).rejects.toThrow(
      "Saygoru can't use its own window.",
    );
    expect(calls.filter(([name]) => name === "launch")).toEqual([
      ["launch", "--", "Photoshop"],
      ["launch", "--", "note"],
    ]);
  });

  it("opens a program that isn't running and waits for its window", async () => {
    let launched = false;
    const { screen } = cli({
      "list-windows": () => ok(launched ? notepad : []),
      launch: () => {
        launched = true;
        return ok({ app: "notepad", pid: 41 });
      },
    });
    await expect(screen.observe(scope, "notepad")).resolves.toMatchObject({ app: "notepad" });
  });

  it("asks the user to restore a minimized window rather than raising it", async () => {
    const { screen } = cli({ "list-windows": () => ok([notepad[0]]) });
    await expect(screen.observe(scope, "notepad")).rejects.toThrow(
      "notepad is minimized. Ask the user to restore its window, then try again.",
    );
  });

  it("acts headlessly on element numbers from the latest observation", async () => {
    const { screen, acted } = cli({
      find: (args) =>
        ok({
          snapshot_id: "s0000000c",
          match: {
            ref_id: args.includes("--surface") ? "@s0000000c:e9" : "@s0000000c:e5",
            role: "menuitem",
          },
        }),
    });
    await screen.observe(scope, "notepad");
    const result = await screen.act(scope, "notepad", [
      { kind: "click", element: 2 },
      { kind: "set", element: 1, value: "-Hello" },
      { kind: "key", key: "S", modifiers: ["cmd", "ctrl", "shift"] },
      { kind: "scroll", direction: "down", element: 1 },
      { kind: "scroll", direction: "up", amount: 5 },
      { kind: "menu", path: ["Edit", "Select All"] },
    ]);
    expect(result).toMatchObject({ completed: 6, observation: { app: "notepad" } });
    expect(result.error).toBeUndefined();
    expect(acted()).toEqual([
      ["click", "--", "@s0000000a:e2"],
      ["set-value", "--", "@s0000000a:e1", "-Hello"],
      ["press", "--window-id", "w-8", "--", "ctrl+shift+s"],
      ["scroll", "--direction", "down", "--amount", "3", "--", "@s0000000a:e1"],
      ["find", "--window-id", "w-8", "--role", "scrollarea", "--first"],
      ["scroll", "--direction", "up", "--amount", "5", "--", "@s0000000c:e5"],
      ["find", "--window-id", "w-8", "--role", "menuitem", "--name=Edit", "--exact", "--first"],
      ["click", "--", "@s0000000c:e5"],
      [
        "find",
        "--window-id",
        "w-8",
        "--surface",
        "menu",
        "--name=Select All",
        "--exact",
        "--first",
      ],
      ["click", "--", "@s0000000c:e9"],
    ]);
  });

  it("refuses gestures that would take the pointer or keyboard, and says what works instead", async () => {
    const { screen, acted } = cli();
    await screen.observe(scope, "notepad");
    for (const [action, message] of [
      [{ kind: "click", x: 10, y: 20 }, "click an element number"],
      [{ kind: "click", element: 1, double: true }, "double and right clicks"],
      [{ kind: "click", element: 1, button: "right" }, "double and right clicks"],
      [{ kind: "type", text: "Hello", element: 1 }, "Use set with the field's whole new text"],
      [{ kind: "key", key: "a", element: 1 }, "Leave out element"],
      [{ kind: "scroll", direction: "down", x: 5, y: 5 }, "scroll an element number"],
    ] as const) {
      const result = await screen.act(scope, "notepad", [action]);
      expect(result).toMatchObject({ completed: 0, error: expect.stringContaining(message) });
    }
    expect(acted()).toEqual([]);
  });

  it("says when the Linux accessibility bus is unreachable", async () => {
    const down = cli({ "list-windows": () => refused("PLATFORM_NOT_SUPPORTED") }, "linux");
    await expect(down.screen.observe(scope, "gedit")).rejects.toThrow(SCREEN_ACCESSIBILITY_MESSAGE);
  });

  it("picks a pop-up's choice by name when it takes no value", async () => {
    const { screen, acted } = cli({ "set-value": () => refused("ACTION_NOT_SUPPORTED") });
    await screen.observe(scope, "notepad");
    await expect(
      screen.act(scope, "notepad", [{ kind: "set", element: 1, value: "UTF-8" }]),
    ).resolves.toMatchObject({ completed: 1 });
    expect(acted().at(-1)).toEqual(["select", "--", "@s0000000a:e1", "UTF-8"]);
  });

  it("stops at the first refused action, says whether it may have landed, and shows the window", async () => {
    const { screen, acted } = cli({
      click: () => refused("TIMEOUT", "unsafe", "chain deadline"),
      "set-value": () => refused("STALE_REF"),
    });
    await screen.observe(scope, "notepad");
    const stale = await screen.act(scope, "notepad", [
      { kind: "set", element: 1, value: "Hi" },
      { kind: "click", element: 2 },
    ]);
    expect(stale).toMatchObject({
      completed: 0,
      error:
        "notepad changed since the last observation. Observe it again and use the new element numbers.",
      observation: { app: "notepad" },
    });
    expect(acted()).toHaveLength(1);
    const uncertain = await screen.act(scope, "notepad", [{ kind: "click", element: 2 }]);
    expect(uncertain.error).toBe(
      "notepad didn't respond in time. The element may be disabled or still loading. It may have taken effect; check before repeating it.",
    );
  });

  it("keeps the CLI's internals out of what the bot reads", async () => {
    const { screen } = cli({
      snapshot: () => refused("INTERNAL", "safe", "private file parent C:\\Users\\someone"),
    });
    await expect(screen.observe(scope, "notepad")).rejects.toThrow(
      "Screen control failed. Try again.",
    );
  });

  it("keeps the count of actions that ran when the window is gone afterwards", async () => {
    let closed = false;
    const { screen } = cli({
      "list-windows": () => ok(closed ? [] : notepad),
      launch: () => refused("APP_NOT_FOUND"),
      press: () => {
        closed = true;
        return ok({});
      },
    });
    await expect(
      screen.act(scope, "notepad", [{ kind: "key", key: "w", modifiers: ["cmd"] }]),
    ).resolves.toEqual({
      completed: 1,
      error: 'No app named "notepad" is open. Ask the user to open it, then try again.',
    });
  });

  it("asks for an observation before element numbers mean anything", async () => {
    const { screen } = cli();
    await expect(
      screen.act(scope, "notepad", [{ kind: "click", element: 3 }]),
    ).resolves.toMatchObject({
      completed: 0,
      error: "Observe notepad before using element numbers.",
    });
  });

  it("caps the rows and says the rest were cut off", async () => {
    const children = Array.from({ length: HOST_SCREEN_MAX_ELEMENTS + 5 }, (_, index) => ({
      ref_id: `@s0000000a:e${index}`,
      role: "button",
    }));
    const { screen } = cli({
      snapshot: () => ok({ ...snapshot, tree: { role: "window", children } }),
    });
    const { tree } = await screen.observe(scope, "notepad");
    expect(tree.split("\n")).toHaveLength(HOST_SCREEN_MAX_ELEMENTS + 1);
    expect(tree).toMatch(/Some rows were cut off/);
  });

  it("shrinks a large screenshot and still observes a window that refuses capture", async () => {
    const fitImage = vi.fn(() => ({ png: Buffer.from("small"), width: 1568, height: 784 }));
    const run = vi.fn(async (args: readonly string[]) =>
      args[0] === "list-windows"
        ? ok(notepad)
        : args[0] === "snapshot"
          ? ok(snapshot)
          : ok({ ...screenshot, width: 3200, height: 1600 }),
    );
    const screen = createAgentDesktopHostScreen({ platform: "win32", run, selfPid: 99, fitImage });
    await expect(screen.observe(scope, "notepad")).resolves.toMatchObject({
      image: { data: Buffer.from("small").toString("base64"), width: 1568, height: 784 },
    });
    expect(fitImage).toHaveBeenCalledWith(expect.any(Buffer), 1568);
    const { screen: refusing } = cli({ screenshot: () => refused("PERM_DENIED") });
    const observed = await refusing.observe(scope, "notepad");
    expect(observed.image).toBeUndefined();
    expect(observed.tree).toContain("[1]");
  });

  it("says screen control stopped responding when the CLI prints no envelope", async () => {
    const { screen, run } = cli();
    run.mockRejectedValueOnce(new Error("exit 3221225477"));
    await expect(screen.observe(scope, "notepad")).rejects.toThrow(
      "Screen control stopped responding. Try again.",
    );
  });
});

describe("agent-desktop CLI", () => {
  it("names the likely cause when Windows won't start the driver", async () => {
    const run = agentDesktopCli({
      platform: "win32",
      command: async () => "/missing/agent-desktop.exe",
      home: "/missing",
    });
    const result = run(["version"], new AbortController().signal);
    await expect(result).rejects.toThrow(HostScreenError);
    await expect(result).rejects.toThrow(SCREEN_DRIVER_BLOCKED_MESSAGE);
  });

  it("reads the envelope printed with a refusal's exit code", async () => {
    const run = agentDesktopCli({
      platform: "win32",
      command: async () => process.execPath,
      home: "/missing",
    });
    const script = `console.log(JSON.stringify({ ok: false, error: { code: "STALE_REF", home: process.env.AGENT_DESKTOP_HOME } })); process.exit(1)`;
    await expect(run(["-e", script], new AbortController().signal)).resolves.toEqual({
      ok: false,
      error: { code: "STALE_REF", home: "/missing" },
    });
  });

  it("gives the Linux driver the desktop session it runs in, and nothing else", () => {
    const session = {
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "wayland-0",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      XDG_RUNTIME_DIR: "/run/user/1000",
      SECRET_TOKEN: "placeholder",
    };
    const linux = agentDesktopEnvironment("linux", "/missing", session);
    const { SECRET_TOKEN: _, ...display } = session;
    expect(linux).toMatchObject({ ...display, AGENT_DESKTOP_HOME: "/missing" });
    expect(linux.SECRET_TOKEN).toBeUndefined();
    expect(agentDesktopEnvironment("win32", "/missing", session).DISPLAY).toBeUndefined();
  });
});

describe("full control on Linux", () => {
  const bounds = { x: 100, y: 50, width: 880, height: 448 };
  const gedit = (focused: boolean) => [
    { id: "w-8", title: "Untitled", app_name: "gedit", pid: 41, is_focused: focused, bounds },
  ];

  it("brings the app forward on X11 and drives the real pointer and keyboard", async () => {
    let focused = false;
    const { screen, acted } = cli(
      {
        "list-windows": () => ok(gedit(focused)),
        "focus-window": () => {
          focused = true;
          return ok({});
        },
        find: () => ok({ match: { ref_id: "@s0000000a:e1" } }),
      },
      "linux",
      { fullControl: {} },
    );
    await screen.observe(scope, "gedit");
    const result = await screen.act(scope, "gedit", [
      { kind: "click", x: 10, y: 20 },
      { kind: "click", x: 10, y: 20, double: true, button: "right" },
      { kind: "click", element: 2, double: true },
      { kind: "type", text: "Hello" },
      { kind: "key", key: "S", modifiers: ["cmd", "shift"] },
      { kind: "scroll", direction: "down", amount: 2, x: 0, y: 0 },
      { kind: "scroll", direction: "up", element: 1 },
    ]);
    expect(result).toMatchObject({ completed: 7 });
    expect(acted()).toEqual([
      ["focus-window", "--window-id", "w-8"],
      ["--headed", "mouse-click", "--xy=110,70", "--button", "left", "--count", "1"],
      ["--headed", "mouse-click", "--xy=110,70", "--button", "right", "--count", "2"],
      ["--headed", "double-click", "--", "@s0000000a:e2"],
      ["find", "--window-id", "w-8", "--state", "focused", "--first"],
      ["--headed", "type", "--", "@s0000000a:e1", "Hello"],
      ["--headed", "press", "--window-id", "w-8", "--", "ctrl+shift+s"],
      ["--headed", "mouse-wheel", "--x", "100", "--y", "50", "--dy=-2", "--dx=0"],
      ["--headed", "scroll", "--direction", "up", "--amount", "3", "--", "@s0000000a:e1"],
    ]);
  });

  it("refuses points outside the latest screenshot", async () => {
    const { screen, acted } = cli({ "list-windows": () => ok(gedit(true)) }, "linux", {
      fullControl: {},
    });
    await screen.observe(scope, "gedit");
    await expect(
      screen.act(scope, "gedit", [{ kind: "click", x: 881, y: 10 }]),
    ).resolves.toMatchObject({ completed: 0, error: "That point is outside the screenshot." });
    expect(acted()).toEqual([]);
  });

  function wayland() {
    const sent: unknown[][] = [];
    const input: WaylandInput = {
      capture: vi.fn(async () => ({ png: Buffer.from("desktop"), width: 3136, height: 1960 })),
      click: vi.fn(async (...args) => void sent.push(["click", ...args.slice(0, 3)])),
      scroll: vi.fn(async (...args) => void sent.push(["scroll", ...args.slice(0, 3)])),
      type: vi.fn(async (text) => void sent.push(["type", text])),
      press: vi.fn(async (key, modifiers) => void sent.push(["press", key, modifiers])),
      close: vi.fn(async () => undefined),
    };
    const fitImage = vi.fn((_png: Buffer, max: number) => ({
      png: Buffer.from("fitted"),
      width: max,
      height: 980,
    }));
    return { input, sent, fitImage };
  }

  it("shows the whole desktop on Wayland and sends input through the portal", async () => {
    const { input, sent, fitImage } = wayland();
    const { screen, acted } = cli({ "list-windows": () => ok(gedit(true)) }, "linux", {
      fullControl: { wayland: input },
      fitImage,
    });
    const observation = await screen.observe(scope, "gedit");
    expect(observation.image).toMatchObject({ width: 1568, height: 980 });
    const result = await screen.act(scope, "gedit", [
      { kind: "click", x: 100, y: 50 },
      { kind: "click", element: 1 },
      { kind: "type", text: "Hi" },
      { kind: "key", key: "s", modifiers: ["cmd"] },
      { kind: "scroll", direction: "down", x: 10, y: 10 },
    ]);
    expect(result).toMatchObject({ completed: 5 });
    expect(sent).toEqual([
      ["click", 200, 100, { button: "left", count: 1 }],
      ["type", "Hi"],
      ["press", "s", ["ctrl"]],
      ["scroll", 20, 20, { dx: 0, dy: 3 }],
    ]);
    // Element clicks stay accessibility actions; the CLI never takes a screenshot itself.
    expect(acted()).toEqual([["click", "--", "@s0000000a:e1"]]);
    await screen.close();
    expect(input.close).toHaveBeenCalledOnce();
  });

  it("sends no Wayland input while another app is in front", async () => {
    const { input, sent } = wayland();
    const { screen } = cli({ "list-windows": () => ok(gedit(false)) }, "linux", {
      fullControl: { wayland: input },
    });
    await screen.observe(scope, "gedit");
    for (const action of [
      { kind: "click", x: 1, y: 1 },
      { kind: "type", text: "x" },
      { kind: "key", key: "return" },
    ] as const)
      await expect(screen.act(scope, "gedit", [action])).resolves.toMatchObject({
        completed: 0,
        error: expect.stringContaining("isn't the front window"),
      });
    expect(sent).toEqual([]);
  });
});
