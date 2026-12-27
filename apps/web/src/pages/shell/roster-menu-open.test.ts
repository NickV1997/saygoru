// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { moreButtonMenuEvent, openedByMoreButton, openedByTouch } from "./roster-menu-open";

afterEach(() => vi.unstubAllGlobals());

const hover = (matches: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(hover: none)" && matches,
  }));

it("treats a touch hold as a drag, not a menu", () => {
  hover(false);
  expect(openedByTouch(new Event("touchstart"))).toBe(true);
  const androidLongPress = new MouseEvent("contextmenu");
  Object.defineProperty(androidLongPress, "pointerType", { value: "touch" });
  expect(openedByTouch(androidLongPress)).toBe(true);
});

it("keeps a mouse right-click opening the menu", () => {
  hover(false);
  expect(openedByTouch(new MouseEvent("contextmenu"))).toBe(false);
});

it("lets the … button open the menu, even on a phone", () => {
  hover(true);
  const event = moreButtonMenuEvent("contextmenu", { clientX: 1, clientY: 2 });
  expect(openedByMoreButton(event)).toBe(true);
  expect(openedByMoreButton(new MouseEvent("contextmenu"))).toBe(false);
});
