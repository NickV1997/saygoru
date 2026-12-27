/** Who may open an agent's menu: a mouse right-click or the … button, not a touch hold. */

const MORE_BUTTON_EVENTS = new WeakSet<Event>();

/** The contextmenu event the … button sends to its row, which opens even on a touch screen. */
export function moreButtonMenuEvent(type: string, init: MouseEventInit): MouseEvent {
  const event = new MouseEvent(type, init);
  MORE_BUTTON_EVENTS.add(event);
  return event;
}

export function openedByMoreButton(event: Event | undefined): boolean {
  return Boolean(event && MORE_BUTTON_EVENTS.has(event));
}

/** A long press: touch events, a touch pointer, or any press on a screen without hover. */
export function openedByTouch(event: Event | undefined): boolean {
  if (!event) return false;
  if (event.type.startsWith("touch")) return true;
  if ("pointerType" in event && (event as PointerEvent).pointerType === "touch") return true;
  return typeof window !== "undefined" && window.matchMedia?.("(hover: none)").matches === true;
}
