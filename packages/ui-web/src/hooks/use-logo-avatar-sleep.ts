import { useEffect, useState } from "react";

/** A creature that has been idle this long curls up and dozes in the roster. */
export const LOGO_AVATAR_SLEEP_AFTER_MS = 2 * 60 * 60_000;

/** Longest delay setTimeout accepts; later wake-ups simply re-arm. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * True once an idle bot's last chat activity is older than the sleep threshold.
 * One timer per avatar fires at the moment it should doze off; nothing polls.
 */
export function useLogoAvatarSleep(lastActiveAt: string | undefined, idle: boolean): boolean {
  const since = lastActiveAt ? Date.parse(lastActiveAt) : Number.NaN;
  const asleepAt = since + LOGO_AVATAR_SLEEP_AFTER_MS;
  const [, setTick] = useState(0);
  const due = Number.isFinite(asleepAt) && Date.now() >= asleepAt;

  useEffect(() => {
    if (!idle || !Number.isFinite(asleepAt) || due) return;
    const timer = setTimeout(
      () => setTick((tick) => tick + 1),
      Math.min(MAX_TIMER_MS, asleepAt - Date.now() + 50),
    );
    return () => clearTimeout(timer);
  }, [idle, asleepAt, due]);

  return idle && due;
}
