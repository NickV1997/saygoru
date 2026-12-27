import type { RefObject } from "react";
import { useEffect, useRef } from "react";
import type { RosterDropAction, RosterDropTarget } from "./roster-drop";

/** Where a dragged agent can land, keyed by the `data-roster-drop-key` on its element. */
export type TouchDropTargets = Map<string, { target: RosterDropTarget; groupBotIds: string[] }>;

/** How long a finger rests on an agent before moving it drags instead of scrolling. */
export const TOUCH_DRAG_HOLD_MS = 300;
/** Movement before the hold ends that still counts as resting (a scroll otherwise). */
const SCROLL_SLOP_PX = 10;
/** Movement after the hold that starts the drag; less leaves the long-press menu to open. */
const DRAG_START_PX = 6;
const EDGE_SCROLL_PX = 48;

type Gesture = {
  botId: string;
  row: HTMLElement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  armed: boolean;
  dragging: boolean;
  timer: ReturnType<typeof setTimeout>;
  ghost: HTMLElement | null;
};

/**
 * Phones send no HTML drag events, so the roster's drag and drop is rebuilt from touches:
 * rest a finger on an agent, then move it to carry the agent to another section or place.
 * Lifting without moving leaves the long-press menu as it was.
 */
export function useTouchRosterDrag(input: {
  enabled: boolean;
  targets: RefObject<TouchDropTargets>;
  rosterDropAction: (target: RosterDropTarget, sameList: boolean) => RosterDropAction | null;
  applyRosterDrop: (target: RosterDropTarget, sameList: boolean, botIds: string[]) => void;
  setDraggedBotId: (id: string | null) => void;
  setRosterDropKey: (key: string | null) => void;
  closeMenu: () => void;
}) {
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    if (!input.enabled) return;
    let gesture: Gesture | null = null;

    const dropAt = (x: number, y: number, botId: string) => {
      const element = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>("[data-roster-drop-key]");
      const key = element?.dataset.rosterDropKey;
      const entry = key ? latest.current.targets.current?.get(key) : undefined;
      if (!key || !entry) return null;
      const sameList = entry.target.kind === "bot" && entry.groupBotIds.includes(botId);
      return latest.current.rosterDropAction(entry.target, sameList)
        ? { key, entry, sameList }
        : null;
    };

    const end = () => {
      if (!gesture) return;
      clearTimeout(gesture.timer);
      gesture.ghost?.remove();
      gesture.row.style.opacity = "";
      gesture = null;
    };

    const startDrag = (current: Gesture) => {
      current.dragging = true;
      latest.current.closeMenu();
      latest.current.setDraggedBotId(current.botId);
      const rect = current.row.getBoundingClientRect();
      const ghost = current.row.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, {
        position: "fixed",
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        pointerEvents: "none",
        zIndex: "1000",
        opacity: "0.92",
        borderRadius: "12px",
        boxShadow: "0 8px 24px rgb(0 0 0 / 0.35)",
        background: "var(--sidebar-accent, var(--color-sidebar-accent, #333))",
      });
      ghost.dataset.rosterDragGhost = "";
      ghost.removeAttribute("data-roster-drop-key");
      document.body.append(ghost);
      current.ghost = ghost;
      current.row.style.opacity = "0.4";
      navigator.vibrate?.(10);
    };

    const onTouchStart = (event: TouchEvent) => {
      end();
      if (event.touches.length !== 1) return;
      const trigger = (event.target as Element | null)?.closest<HTMLElement>(
        "[data-roster-bot-id]",
      );
      const row = trigger?.closest<HTMLElement>("[data-roster-drop-key]");
      const botId = trigger?.dataset.rosterBotId;
      if (!trigger || !row || !botId) return;
      const touch = event.touches[0]!;
      const current: Gesture = {
        botId,
        row,
        startX: touch.clientX,
        startY: touch.clientY,
        x: touch.clientX,
        y: touch.clientY,
        armed: false,
        dragging: false,
        ghost: null,
        timer: setTimeout(() => {
          current.armed = true;
        }, TOUCH_DRAG_HOLD_MS),
      };
      gesture = current;
    };

    const onTouchMove = (event: TouchEvent) => {
      const current = gesture;
      const touch = event.touches[0];
      if (!current || !touch) return;
      current.x = touch.clientX;
      current.y = touch.clientY;
      const moved = Math.hypot(current.x - current.startX, current.y - current.startY);
      if (!current.armed) {
        // Moving before the hold is a scroll.
        if (moved > SCROLL_SLOP_PX) end();
        return;
      }
      // Once held, the finger owns the list: no scrolling while deciding or dragging.
      if (event.cancelable) event.preventDefault();
      if (!current.dragging) {
        if (moved < DRAG_START_PX) return;
        startDrag(current);
      }
      // The long-press menu may open under the finger; a drag closes it.
      latest.current.closeMenu();
      if (current.ghost) {
        current.ghost.style.transform = `translate(${current.x - current.startX}px, ${current.y - current.startY}px)`;
      }
      const scroller = scrollParent(current.row);
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        if (current.y < bounds.top + EDGE_SCROLL_PX) scroller.scrollTop -= 12;
        else if (current.y > bounds.bottom - EDGE_SCROLL_PX) scroller.scrollTop += 12;
      }
      latest.current.setRosterDropKey(dropAt(current.x, current.y, current.botId)?.key ?? null);
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      if (current.dragging) {
        // No tap on whatever sits under the finger.
        if (event.cancelable) event.preventDefault();
        const drop = dropAt(current.x, current.y, current.botId);
        if (drop) {
          latest.current.applyRosterDrop(drop.entry.target, drop.sameList, drop.entry.groupBotIds);
        } else {
          latest.current.setDraggedBotId(null);
          latest.current.setRosterDropKey(null);
        }
      }
      end();
    };

    const onTouchCancel = () => {
      if (gesture?.dragging) {
        latest.current.setDraggedBotId(null);
        latest.current.setRosterDropKey(null);
      }
      end();
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd, { passive: false });
    document.addEventListener("touchcancel", onTouchCancel);
    return () => {
      end();
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [input.enabled]);
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}
