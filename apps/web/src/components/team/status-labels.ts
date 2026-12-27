import { useLingui } from "@lingui/react/macro";
import type { RoomMood } from "./team-room-state";

/** Words for an agent's state, shared by the meeting lobby and the dashboard. */
export function useStatusLabels() {
  const { t } = useLingui();
  return (mood: RoomMood): string => {
    switch (mood) {
      case "needs-you":
        return t`Needs you`;
      case "working":
        return t`Working`;
      case "trouble":
        return t`Hit a problem`;
      case "news":
        return t`Has news`;
      case "napping":
        return t`Napping`;
      default:
        return t`Free`;
    }
  };
}

/** Needs-you first, napping last: the order agents are listed in. */
export const MOOD_ORDER: Record<RoomMood, number> = {
  "needs-you": 0,
  trouble: 1,
  news: 2,
  working: 3,
  around: 4,
  napping: 5,
};
