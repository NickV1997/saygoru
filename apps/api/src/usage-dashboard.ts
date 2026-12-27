import type { UsageDashboard } from "@saygoru/contracts";

export const USAGE_DASHBOARD_DAYS = 30;

export interface UsageRow {
  botId: string | null;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  createdAt: Date;
}

type Tally = UsageDashboard["totals"];

function empty(): Tally {
  return { totalTokens: 0, costUsd: 0, unpricedCalls: 0, modelCalls: 0 };
}

function add(tally: Tally, row: UsageRow) {
  tally.modelCalls += 1;
  tally.totalTokens += row.totalTokens ?? (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
  if (row.costUsd === null) tally.unpricedCalls += 1;
  else tally.costUsd += row.costUsd;
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Totals for the dashboard: overall, per agent (busiest first) and per day (oldest first). */
export function tallyUsage(
  rows: readonly UsageRow[],
  now: Date,
  days = USAGE_DASHBOARD_DAYS,
): UsageDashboard {
  const totals = empty();
  const bots = new Map<string | null, Tally>();
  const byDay = new Map<string, Tally>();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    byDay.set(dayOf(new Date(now.getTime() - offset * 86_400_000)), empty());
  }
  for (const row of rows) {
    add(totals, row);
    const bot = bots.get(row.botId) ?? empty();
    add(bot, row);
    bots.set(row.botId, bot);
    const day = byDay.get(dayOf(row.createdAt));
    if (day) add(day, row);
  }
  return {
    days,
    totals,
    byBot: [...bots]
      .map(([botId, tally]) => ({ botId, ...tally }))
      .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens),
    byDay: [...byDay].map(([day, tally]) => ({ day, ...tally })),
  };
}

export function usageDashboardSince(now: Date, days = USAGE_DASHBOARD_DAYS): Date {
  const start = new Date(now.getTime() - (days - 1) * 86_400_000);
  start.setUTCHours(0, 0, 0, 0);
  return start;
}
