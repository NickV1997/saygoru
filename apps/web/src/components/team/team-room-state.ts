import type { Bot } from "@saygoru/contracts";
import { LOGO_AVATAR_SLEEP_AFTER_MS } from "@saygoru/ui-web";

/** What an agent is up to right now, for its status pill and the head counts. */
export type RoomMood = "needs-you" | "working" | "trouble" | "news" | "napping" | "around";

const NEEDS_YOU = new Set(["waiting_input", "waiting_takeover"]);
const WORKING = new Set(["queued", "leased", "running"]);

export function roomMood(bot: Bot, now = Date.now()): RoomMood {
  if (bot.incomingCall || NEEDS_YOU.has(bot.status)) return "needs-you";
  if (WORKING.has(bot.status)) return "working";
  if (bot.runErrorId) return "trouble";
  if (bot.unread && bot.preview) return "news";
  if (now - Date.parse(bot.updatedAt) >= LOGO_AVATAR_SLEEP_AFTER_MS) return "napping";
  return "around";
}

/** Morning: the first visit of the day before noon, when the team wakes up to greet you. */
export function isMorningVisit(now: Date, lastVisitDay: string | null): boolean {
  return now.getHours() >= 4 && now.getHours() < 12 && lastVisitDay !== dayKey(now);
}

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** "4m", "3h", "2d": how long since a creature last did anything. */
export function sinceLabel(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
