/**
 * How close you and a creature have grown, from how much you have talked. It only ever
 * shows as small touches on the creature (rosy cheeks, a tuft, a flower, sparkly eyes)
 * and a little more affection in how it idles. Never a score, never a streak.
 */
export const BOND_THRESHOLDS = [10, 50, 150, 400] as const;

export type BondLevel = 0 | 1 | 2 | 3 | 4;

/** Level from the number of messages the user has sent this creature. */
export function bondLevel(userMessages: number): BondLevel {
  let level = 0;
  for (const threshold of BOND_THRESHOLDS) if (userMessages >= threshold) level += 1;
  return level as BondLevel;
}

/** Words for a level, for labels and tooltips. */
export const BOND_NAMES = [
  "New friends",
  "Getting close",
  "Good friends",
  "Close friends",
  "Best friends",
] as const;
