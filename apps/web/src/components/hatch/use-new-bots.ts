import type { Bot } from "@saygoru/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { startHatch } from "./hatching-bots";

/** A bot created longer ago than this is not new, however it reached this list. */
const NEWBORN_MS = 10 * 60_000;

/**
 * Notices bots that are new since the roster loaded (made in the create dialog, by the
 * Wizard, or by another bot) and queues them for their hatching welcome. Switching spaces,
 * the first load, and bringing a bot back from the archive are not births.
 */
export function useNewBots(
  bots: readonly Bot[],
  ready: boolean,
  spaceKey: string | null,
  archivedBots: readonly Bot[],
): { newborn: Bot | null; dismiss: () => void } {
  const known = useRef<Set<string> | null>(null);
  const knownSpace = useRef<string | null>(null);
  const archived = useRef(new Set<string>());
  const [queue, setQueue] = useState<Bot[]>([]);

  useEffect(() => {
    if (!ready) return;
    const ids = new Set(bots.map((bot) => bot.id));
    if (!known.current || knownSpace.current !== spaceKey) {
      known.current = ids;
      knownSpace.current = spaceKey;
      archived.current = new Set(archivedBots.map((bot) => bot.id));
      return;
    }
    const born = bots.filter(
      (bot) =>
        !known.current!.has(bot.id) &&
        !archived.current.has(bot.id) &&
        // Only truly new ones: a bot that moved in from elsewhere is not a hatchling.
        !(Date.parse(bot.createdAt) < Date.now() - NEWBORN_MS),
    );
    known.current = ids;
    archived.current = new Set(archivedBots.map((bot) => bot.id));
    if (!born.length) return;
    for (const bot of born) startHatch(bot.id);
    setQueue((current) => [...current, ...born]);
  }, [bots, ready, spaceKey, archivedBots]);

  const dismiss = useCallback(() => setQueue((current) => current.slice(1)), []);
  return { newborn: queue[0] ?? null, dismiss };
}
