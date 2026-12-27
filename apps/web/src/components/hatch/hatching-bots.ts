import { HATCH_MS } from "@saygoru/ui-web";
import { useSyncExternalStore } from "react";

/**
 * Which bots are hatching right now. A new bot hatches in the sidebar and on the welcome
 * card at once; this tiny store lets both see it without threading props through the
 * shell.
 */
const hatching = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Starts a bot's hatch; it ends by itself once the animation has played. */
export function startHatch(botId: string): void {
  if (hatching.has(botId)) return;
  hatching.add(botId);
  notify();
  setTimeout(() => {
    hatching.delete(botId);
    notify();
  }, HATCH_MS + 200);
}

export function useBotHatching(botId: string): boolean {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return hatching.has(botId);
}

/** For tests. */
export function resetHatching(): void {
  hatching.clear();
  notify();
}
