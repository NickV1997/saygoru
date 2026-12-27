// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TouchDropTargets } from "./use-touch-roster-drag";
import { TOUCH_DRAG_HOLD_MS, useTouchRosterDrag } from "./use-touch-roster-drag";

const section = { kind: "section" as const, sectionId: "turf" };
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
type Hooks = Omit<Parameters<typeof useTouchRosterDrag>[0], "enabled" | "targets">;
let hooks: { [K in keyof Hooks]: Mock<Hooks[K]> };
let pointAt: Element | null;

function Harness() {
  const targets = { current: new Map() as TouchDropTargets };
  targets.current.set("header:turf", { target: section, groupBotIds: [] });
  useTouchRosterDrag({ enabled: true, targets, ...hooks });
  return (
    <>
      <div data-roster-drop-key="row:bot:a">
        <button type="button" data-roster-bot-id="a">
          <span id="agent">Agent</span>
        </button>
      </div>
      <div id="header" data-roster-drop-key="header:turf">
        Turf Business
      </div>
    </>
  );
}

function touch(type: string, x: number, y: number, target: Element) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touches = type === "touchend" ? [] : [{ clientX: x, clientY: y }];
  Object.defineProperty(event, "touches", { value: touches });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hooks = {
    rosterDropAction: vi.fn<Hooks["rosterDropAction"]>(() => ({
      action: "move",
      sectionId: "turf",
    })),
    applyRosterDrop: vi.fn<Hooks["applyRosterDrop"]>(),
    setDraggedBotId: vi.fn<Hooks["setDraggedBotId"]>(),
    setRosterDropKey: vi.fn<Hooks["setRosterDropKey"]>(),
    closeMenu: vi.fn<Hooks["closeMenu"]>(),
  };
  pointAt = null;
  document.elementFromPoint = () => pointAt;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("holding an agent, then moving it onto a section, moves it there", () => {
  const agent = document.getElementById("agent")!;
  touch("touchstart", 10, 10, agent);
  vi.advanceTimersByTime(TOUCH_DRAG_HOLD_MS);
  pointAt = document.getElementById("header");
  const move = touch("touchmove", 10, 60, agent);
  expect(move.defaultPrevented).toBe(true);
  expect(hooks.setDraggedBotId).toHaveBeenCalledWith("a");
  expect(hooks.closeMenu).toHaveBeenCalled();
  expect(hooks.setRosterDropKey).toHaveBeenLastCalledWith("header:turf");
  expect(document.querySelector("[data-roster-drag-ghost]")).not.toBeNull();
  touch("touchend", 10, 60, agent);
  expect(hooks.applyRosterDrop).toHaveBeenCalledWith(section, false, []);
  expect(document.querySelector("[data-roster-drag-ghost]")).toBeNull();
});

it("moving before the hold scrolls the list instead of dragging", () => {
  const agent = document.getElementById("agent")!;
  touch("touchstart", 10, 10, agent);
  const move = touch("touchmove", 10, 60, agent);
  vi.advanceTimersByTime(TOUCH_DRAG_HOLD_MS);
  touch("touchmove", 10, 90, agent);
  touch("touchend", 10, 90, agent);
  expect(move.defaultPrevented).toBe(false);
  expect(hooks.setDraggedBotId).not.toHaveBeenCalled();
  expect(hooks.applyRosterDrop).not.toHaveBeenCalled();
});

it("holding without moving leaves the long-press menu alone", () => {
  const agent = document.getElementById("agent")!;
  touch("touchstart", 10, 10, agent);
  vi.advanceTimersByTime(TOUCH_DRAG_HOLD_MS * 3);
  touch("touchend", 10, 10, agent);
  expect(hooks.setDraggedBotId).not.toHaveBeenCalled();
  expect(hooks.closeMenu).not.toHaveBeenCalled();
});

it("letting go somewhere that is not a drop target cancels the drag", () => {
  const agent = document.getElementById("agent")!;
  touch("touchstart", 10, 10, agent);
  vi.advanceTimersByTime(TOUCH_DRAG_HOLD_MS);
  touch("touchmove", 10, 60, agent);
  touch("touchend", 10, 60, agent);
  expect(hooks.applyRosterDrop).not.toHaveBeenCalled();
  expect(hooks.setDraggedBotId).toHaveBeenLastCalledWith(null);
});
