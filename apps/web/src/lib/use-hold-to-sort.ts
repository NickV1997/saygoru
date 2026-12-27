import type { RefObject } from "react";
import { useEffect, useRef, useState } from "react";

/** How long a finger rests on a row before moving it reorders instead of scrolling. */
export const HOLD_TO_SORT_MS = 300;
const SCROLL_SLOP_PX = 10;
const DRAG_START_PX = 5;

type Drag = {
  id: string;
  pointerId: number;
  touch: boolean;
  startX: number;
  startY: number;
  armed: boolean;
  dragging: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  order: string[];
};

/** Moves `id` to where `y` falls among the rows, judged by each other row's midpoint. */
export function orderForPointer(
  order: readonly string[],
  id: string,
  y: number,
  rowMidpoints: ReadonlyMap<string, number>,
): string[] {
  const rest = order.filter((item) => item !== id);
  const index = rest.findIndex((item) => y < (rowMidpoints.get(item) ?? Number.POSITIVE_INFINITY));
  rest.splice(index < 0 ? rest.length : index, 0, id);
  return rest;
}

/**
 * Reorder a list by pressing and dragging its rows (`data-sort-id` inside `container`). A mouse
 * drags as soon as it moves; a finger first rests on the row, so a quick swipe still scrolls.
 * Returns the order to show while a drag is under way, or null when none is.
 */
export function useHoldToSort(input: {
  container: RefObject<HTMLElement | null>;
  ids: readonly string[];
  enabled: boolean;
  onReorder: (ids: string[]) => void;
}): { preview: string[] | null; draggingId: string | null } {
  const [preview, setPreview] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    const container = input.container.current;
    if (!input.enabled || !container) return;
    let drag: Drag | null = null;

    const rows = () =>
      new Map(
        [...container.querySelectorAll<HTMLElement>("[data-sort-id]")].map((row) => {
          const rect = row.getBoundingClientRect();
          return [row.dataset.sortId!, rect.top + rect.height / 2] as const;
        }),
      );

    const finish = (commit: boolean) => {
      const current = drag;
      drag = null;
      if (!current) return;
      clearTimeout(current.timer);
      document.removeEventListener("touchmove", blockScroll);
      if (current.dragging) {
        setPreview(null);
        setDraggingId(null);
        // The press that ended a drag is not also a tap on the row.
        window.addEventListener("click", swallowClick, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 0);
        if (commit && current.order.join() !== latest.current.ids.join()) {
          latest.current.onReorder(current.order);
        }
      }
    };

    const blockScroll = (event: TouchEvent) => {
      if (drag?.armed && event.cancelable) event.preventDefault();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || drag) return;
      const target = event.target as HTMLElement;
      // Checkboxes and other controls inside a row keep their own press.
      if (target.closest("[data-sort-ignore], input, [role='checkbox']")) return;
      const row = target.closest<HTMLElement>("[data-sort-id]");
      if (!row || !container.contains(row)) return;
      const touch = event.pointerType === "touch";
      const current: Drag = {
        id: row.dataset.sortId!,
        pointerId: event.pointerId,
        touch,
        startX: event.clientX,
        startY: event.clientY,
        armed: !touch,
        dragging: false,
        timer: undefined,
        order: [...latest.current.ids],
      };
      if (touch) {
        current.timer = setTimeout(() => {
          current.armed = true;
          navigator.vibrate?.(10);
        }, HOLD_TO_SORT_MS);
        document.addEventListener("touchmove", blockScroll, { passive: false });
      }
      drag = current;
    };

    const onPointerMove = (event: PointerEvent) => {
      const current = drag;
      if (!current || event.pointerId !== current.pointerId) return;
      const moved = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.armed) {
        if (moved > SCROLL_SLOP_PX) finish(false);
        return;
      }
      if (!current.dragging) {
        if (moved < DRAG_START_PX) return;
        current.dragging = true;
        setDraggingId(current.id);
      }
      event.preventDefault();
      current.order = orderForPointer(current.order, current.id, event.clientY, rows());
      setPreview(current.order);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (drag && event.pointerId === drag.pointerId) finish(true);
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (drag && event.pointerId === drag.pointerId) finish(false);
    };
    // A held finger would otherwise open the browser's own long-press menu.
    const onContextMenu = (event: Event) => {
      if (drag?.touch) event.preventDefault();
    };

    container.addEventListener("pointerdown", onPointerDown);
    container.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      finish(false);
      container.removeEventListener("pointerdown", onPointerDown);
      container.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [input.enabled, input.container]);

  return { preview, draggingId };
}

function swallowClick(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}
