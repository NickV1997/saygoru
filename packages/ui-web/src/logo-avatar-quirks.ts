import type { RefObject } from "react";
import { useEffect } from "react";

/**
 * Little things a creature does on its own when nobody is asking it for anything: a hop,
 * a stretch, a sneeze, a peek at its neighbour. Each creature picks its own quirk at its
 * own random moment, so a sidebar full of them never moves in lockstep and never repeats
 * the same loop. Quirks are CSS keyframes switched on by `data-quirk` on the SVG; nothing
 * re-renders, and nothing runs while the creature is off screen or the user asked for
 * reduced motion.
 */
export interface LogoAvatarQuirk {
  name: string;
  ms: number;
  weight: number;
}

/** Awake and idle. Weights keep the big moves rare and the small ones common. */
export const AWAKE_QUIRKS: readonly LogoAvatarQuirk[] = [
  { name: "look-around", ms: 2400, weight: 9 },
  { name: "double-blink", ms: 700, weight: 8 },
  { name: "hop", ms: 900, weight: 7 },
  { name: "wiggle", ms: 1100, weight: 6 },
  { name: "curious", ms: 2000, weight: 5 },
  { name: "lean-peek", ms: 2200, weight: 5 },
  { name: "wink", ms: 800, weight: 4 },
  { name: "stretch", ms: 1800, weight: 4 },
  { name: "bounce", ms: 1600, weight: 4 },
  { name: "shake", ms: 1000, weight: 4 },
  { name: "love", ms: 1800, weight: 3 },
  { name: "dance", ms: 2600, weight: 3 },
  { name: "tiptoe", ms: 1600, weight: 3 },
  { name: "giggle", ms: 1300, weight: 3 },
  { name: "puff", ms: 1200, weight: 3 },
  { name: "shy", ms: 1900, weight: 3 },
  { name: "eye-roll", ms: 1400, weight: 2 },
  { name: "sneeze", ms: 1500, weight: 2 },
  { name: "surprised", ms: 1200, weight: 2 },
  { name: "double-hop", ms: 1400, weight: 2 },
  { name: "nod-off", ms: 2800, weight: 2 },
  { name: "derp", ms: 1000, weight: 1 },
  { name: "spin", ms: 1500, weight: 1 },
];

/** Asleep: dreams, not tricks. */
export const SLEEPING_QUIRKS: readonly LogoAvatarQuirk[] = [
  { name: "dream-twitch", ms: 900, weight: 5 },
  { name: "roll-over", ms: 2400, weight: 3 },
  { name: "dream-smile", ms: 2200, weight: 2 },
];

/** First quirk lands somewhere in this window, so a page of creatures wakes up unevenly. */
const FIRST_MIN_MS = 1_500;
const FIRST_MAX_MS = 12_000;
/** Then a pause of this long between quirks. */
const GAP_MIN_MS = 5_000;
const GAP_MAX_MS = 20_000;
/** Sleepers stir less often. */
const SLEEP_GAP_FACTOR = 2.2;

/** Picks a weighted quirk, never the same one twice in a row. */
export function pickQuirk(
  quirks: readonly LogoAvatarQuirk[],
  previous: string | undefined,
  random: () => number = Math.random,
): LogoAvatarQuirk {
  const options = quirks.filter((quirk) => quirk.name !== previous);
  const total = options.reduce((sum, quirk) => sum + quirk.weight, 0);
  let roll = random() * total;
  for (const quirk of options) {
    roll -= quirk.weight;
    if (roll < 0) return quirk;
  }
  return options[options.length - 1] ?? quirks[0]!;
}

function between(min: number, max: number) {
  return min + Math.random() * (max - min);
}

/** Plays one quirk now; returns a cancel function. Also used by the hover reaction. */
export function playQuirk(element: SVGSVGElement, quirk: LogoAvatarQuirk): () => void {
  element.dataset.quirk = quirk.name;
  // Some quirks mirror at random, so a lean or a peek goes either way.
  element.style.setProperty("--logo-quirk-dir", Math.random() < 0.5 ? "1" : "-1");
  const timer = setTimeout(() => {
    if (element.dataset.quirk === quirk.name) delete element.dataset.quirk;
  }, quirk.ms);
  return () => {
    clearTimeout(timer);
    if (element.dataset.quirk === quirk.name) delete element.dataset.quirk;
  };
}

/** Schedules random quirks while the creature is idle and on screen. */
export function useIdleQuirks(
  ref: RefObject<SVGSVGElement | null>,
  enabled: boolean,
  sleeping: boolean,
  bond = 0,
) {
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const quirks = sleeping ? SLEEPING_QUIRKS : quirksForBond(bond);
    const factor = sleeping ? SLEEP_GAP_FACTOR : 1;
    let previous: string | undefined;
    let cancel: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const next = (delay: number) => {
      timer = setTimeout(() => {
        // Busy with a hover reaction: try again shortly.
        if (element.dataset.quirk) return next(1_500);
        const quirk = pickQuirk(quirks, previous);
        previous = quirk.name;
        cancel = playQuirk(element, quirk);
        next(quirk.ms + between(GAP_MIN_MS, GAP_MAX_MS) * factor);
      }, delay);
    };
    next(between(FIRST_MIN_MS, FIRST_MAX_MS) * factor);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [ref, enabled, sleeping, bond]);
}

/** Closer friends are more affectionate: more hearts, giggles and happy dances. */
export function quirksForBond(bond: number): readonly LogoAvatarQuirk[] {
  if (bond <= 0) return AWAKE_QUIRKS;
  return AWAKE_QUIRKS.map((quirk) =>
    quirk.name === "love" || quirk.name === "giggle" || quirk.name === "dance"
      ? { ...quirk, weight: quirk.weight + bond * 2 }
      : quirk,
  );
}

// ── Eyes that follow the pointer ──────────────────────────────────────────────

/** How far the eyes travel toward the pointer, in avatar units (the SVG is 100 wide). */
const LOOK_RANGE = 4.5;
/** Beyond this distance (CSS px) the pointer is not interesting. */
const LOOK_RADIUS = 420;
/** Closer than this, the creature notices you and perks up. */
const NOTICE_RADIUS = 46;
const NOTICE_COOLDOWN_MS = 5_000;
/** A pointer that stops moving stops being interesting after this. */
const LOOK_AWAY_MS = 2_600;

const NOTICED: LogoAvatarQuirk = { name: "noticed", ms: 900, weight: 0 };

interface Watcher {
  element: SVGSVGElement;
  near: boolean;
  noticedAt: number;
}

const watchers = new Set<Watcher>();
let pointer: { x: number; y: number } | null = null;
let frame = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function look(watcher: Watcher, x: number, y: number) {
  watcher.element.style.setProperty("--logo-look-x", `${x.toFixed(2)}px`);
  watcher.element.style.setProperty("--logo-look-y", `${y.toFixed(2)}px`);
}

function update() {
  frame = 0;
  for (const watcher of watchers) {
    if (!pointer) {
      look(watcher, 0, 0);
      watcher.near = false;
      continue;
    }
    const box = watcher.element.getBoundingClientRect();
    if (!box.width) continue;
    const dx = pointer.x - (box.left + box.width / 2);
    const dy = pointer.y - (box.top + box.height * 0.45);
    const distance = Math.hypot(dx, dy);
    if (distance > LOOK_RADIUS) {
      look(watcher, 0, 0);
      watcher.near = false;
      continue;
    }
    const pull = Math.min(1, distance / 60);
    look(
      watcher,
      (dx / (distance || 1)) * LOOK_RANGE * pull,
      (dy / (distance || 1)) * LOOK_RANGE * 0.7 * pull,
    );
    const near = distance < NOTICE_RADIUS;
    const now = Date.now();
    if (near && !watcher.near && now - watcher.noticedAt > NOTICE_COOLDOWN_MS) {
      watcher.noticedAt = now;
      if (!watcher.element.dataset.quirk) playQuirk(watcher.element, NOTICED);
    }
    watcher.near = near;
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(update);
}

function onMove(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    pointer = null;
    schedule();
  }, LOOK_AWAY_MS);
}

function onLeave() {
  pointer = null;
  schedule();
}

/** Eyes drift toward the pointer while it moves nearby; one shared listener for all. */
export function usePointerLook(ref: RefObject<SVGSVGElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element || typeof window === "undefined") return;
    if (typeof requestAnimationFrame === "undefined") return;
    const watcher: Watcher = { element, near: false, noticedAt: 0 };
    if (!watchers.size) {
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      window.addEventListener("blur", onLeave);
    }
    watchers.add(watcher);
    return () => {
      watchers.delete(watcher);
      look(watcher, 0, 0);
      if (!watchers.size) {
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        window.removeEventListener("blur", onLeave);
      }
    };
  }, [ref, enabled]);
}
