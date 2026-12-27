import { useLingui } from "@lingui/react/macro";
import type { Bot, UsageDashboard } from "@saygoru/contracts";
import { BotAvatar, Button } from "@saygoru/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Coins, Hourglass, LayoutDashboard, Video, X, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { SpaceQueries } from "../../lib/query";
import { MOOD_ORDER, useStatusLabels } from "../team/status-labels";
import { type RoomMood, roomMood, sinceLabel } from "../team/team-room-state";
import "./dashboard.css";

type Metric = "cost" | "tokens";

const tokenFormat = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: usd < 100 ? 2 : 0,
  }).format(usd);
}

export function formatTokens(tokens: number): string {
  return tokenFormat.format(tokens);
}

/**
 * The agents at a glance: who needs you and who is busy, what the last 30 days cost in
 * tokens and money, each agent's share of it, and one button to call everyone.
 */
export function AgentDashboard({
  bots,
  queries,
  userName,
  onOpenBot,
  onCallEveryone,
  onClose,
}: {
  bots: Bot[];
  queries: SpaceQueries;
  userName: string;
  onOpenBot: (bot: Bot) => void;
  /** Starts a meeting with the whole team; resolves to a problem to show, if any. */
  onCallEveryone: () => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const label = useStatusLabels();
  const usageQuery = useQuery({
    ...queries.usage.dashboard.queryOptions(),
    refetchInterval: 60_000,
  });
  const usage = usageQuery.data ?? null;
  const [metric, setMetric] = useState<Metric>("cost");
  const [calling, setCalling] = useState(false);
  const [problem, setProblem] = useState("");
  const now = Date.now();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = useMemo(() => {
    const spend = new Map(usage?.byBot.map((item) => [item.botId, item]) ?? []);
    return bots
      .map((bot) => ({ bot, mood: roomMood(bot, now), usage: spend.get(bot.id) }))
      .sort(
        (a, b) =>
          MOOD_ORDER[a.mood] - MOOD_ORDER[b.mood] ||
          (b.usage?.costUsd ?? 0) - (a.usage?.costUsd ?? 0) ||
          a.bot.name.localeCompare(b.bot.name),
      );
  }, [bots, usage]);
  const counts = { needsYou: 0, working: 0 };
  for (const row of rows) {
    if (row.mood === "needs-you" || row.mood === "trouble") counts.needsYou += 1;
    if (row.mood === "working") counts.working += 1;
  }
  const knownIds = new Set(bots.map((bot) => bot.id));
  const otherUsage = usage?.byBot
    .filter((item) => !item.botId || !knownIds.has(item.botId))
    .reduce(
      (sum, item) => ({ cost: sum.cost + item.costUsd, tokens: sum.tokens + item.totalTokens }),
      {
        cost: 0,
        tokens: 0,
      },
    );
  const maxShare = Math.max(
    1e-9,
    ...rows.map((row) =>
      metric === "cost" ? (row.usage?.costUsd ?? 0) : (row.usage?.totalTokens ?? 0),
    ),
  );

  const firstName = userName.split(/\s+/)[0] ?? "";
  const hour = new Date().getHours();
  const greeting =
    hour < 12
      ? t`Good morning, ${firstName}`
      : hour < 18
        ? t`Good afternoon, ${firstName}`
        : t`Good evening, ${firstName}`;

  async function callEveryone() {
    if (calling) return;
    setCalling(true);
    setProblem("");
    const failure = await onCallEveryone();
    setCalling(false);
    if (failure) setProblem(failure);
  }

  return (
    <div className="dash" role="dialog" aria-modal="true" aria-labelledby="dash-title">
      <header className="dash-header">
        <div className="dash-heading">
          <p className="dash-eyebrow">
            <LayoutDashboard aria-hidden />
            {t`Dashboard`}
          </p>
          <h1 id="dash-title">{greeting}</h1>
        </div>
        <div className="dash-actions">
          <Button
            className="dash-call"
            onClick={() => void callEveryone()}
            disabled={calling || !bots.length}
          >
            <Video aria-hidden />
            {calling ? t`Calling…` : t`Call everyone`}
          </Button>
          <Button variant="ghost" size="icon" aria-label={t`Close`} onClick={onClose}>
            <X aria-hidden />
          </Button>
        </div>
      </header>
      {problem ? <p className="dash-problem">{problem}</p> : null}

      <section className="dash-tiles" aria-label={t`At a glance`}>
        <Tile
          tone="door"
          icon={<Hourglass aria-hidden />}
          label={t`Need you`}
          value={String(counts.needsYou)}
          note={counts.needsYou ? t`Waiting on an answer or stuck` : t`Nothing waiting`}
        />
        <Tile
          tone="work"
          icon={<Zap aria-hidden />}
          label={t`Working now`}
          value={String(counts.working)}
          note={t`of ${bots.length} agents`}
        />
        <Tile
          tone="neutral"
          icon={<Coins aria-hidden />}
          label={t`Spent · 30 days`}
          value={usage ? formatCost(usage.totals.costUsd) : "–"}
          note={
            usage?.totals.unpricedCalls
              ? t`${usage.totals.unpricedCalls} calls had no price`
              : t`${usage?.totals.modelCalls ?? 0} model calls`
          }
        />
        <Tile
          tone="neutral"
          icon={<Zap aria-hidden />}
          label={t`Tokens · 30 days`}
          value={usage ? formatTokens(usage.totals.totalTokens) : "–"}
          note={usage ? t`About ${formatTokens(usage.totals.totalTokens / usage.days)} a day` : ""}
        />
      </section>

      <section className="dash-panel" aria-labelledby="dash-usage-title">
        <div className="dash-panel-head">
          <h2 id="dash-usage-title">{t`Usage, last 30 days`}</h2>
          <fieldset className="dash-toggle" aria-label={t`Show`}>
            <button
              type="button"
              aria-pressed={metric === "cost"}
              onClick={() => setMetric("cost")}
            >
              {t`Cost`}
            </button>
            <button
              type="button"
              aria-pressed={metric === "tokens"}
              onClick={() => setMetric("tokens")}
            >
              {t`Tokens`}
            </button>
          </fieldset>
        </div>
        {usage ? (
          <UsageChart usage={usage} metric={metric} />
        ) : (
          <p className="dash-muted">
            {usageQuery.isError ? t`Usage could not be loaded.` : t`Loading usage…`}
          </p>
        )}
      </section>

      <section className="dash-panel" aria-labelledby="dash-agents-title">
        <div className="dash-panel-head">
          <h2 id="dash-agents-title">{t`Your agents`}</h2>
          <span className="dash-muted">
            {metric === "cost" ? t`Spend` : t`Tokens`} · {t`30 days`}
          </span>
        </div>
        <ul className="dash-agents">
          {rows.map(({ bot, mood, usage: spend }) => {
            const amount = metric === "cost" ? (spend?.costUsd ?? 0) : (spend?.totalTokens ?? 0);
            return (
              <li key={bot.id}>
                <button type="button" className="dash-agent" onClick={() => onOpenBot(bot)}>
                  <BotAvatar
                    color={bot.color}
                    avatarSet={bot.avatarSet}
                    identity={bot.id}
                    size={40}
                    status={bot.status}
                    lastActiveAt={bot.updatedAt}
                    bond={bot.bond}
                  />
                  <span className="dash-agent-main">
                    <span className="dash-agent-name">{bot.name}</span>
                    <span className="dash-agent-doing">
                      <span className="dash-status" data-mood={mood}>
                        {label(mood)}
                      </span>
                      <span className="dash-agent-preview">{doing(bot, mood)}</span>
                    </span>
                  </span>
                  <span className="dash-agent-when" title={t`Last active`}>
                    {sinceLabel(bot.updatedAt, now)}
                  </span>
                  <span className="dash-agent-usage">
                    <span className="dash-agent-amount">
                      {metric === "cost" ? formatCost(amount) : formatTokens(amount)}
                    </span>
                    <span className="dash-share" aria-hidden>
                      <span style={{ width: `${(amount / maxShare) * 100}%` }} />
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="dash-chevron" />
                </button>
              </li>
            );
          })}
        </ul>
        {otherUsage && (otherUsage.cost > 0 || otherUsage.tokens > 0) ? (
          <p className="dash-muted dash-other">
            {t`Other usage (setup, removed agents): ${formatCost(otherUsage.cost)} · ${formatTokens(otherUsage.tokens)} tokens`}
          </p>
        ) : null}
      </section>
    </div>
  );
}

/** What the agent is up to, in one line: its last words, or what its state means. */
function doing(bot: Bot, mood: RoomMood): string {
  const text = bot.preview.replace(/\s+/g, " ").trim();
  if (text) return text.length > 90 ? `${text.slice(0, 89)}…` : text;
  return mood === "napping" ? "Quiet for a while" : "";
}

function Tile({
  tone,
  icon,
  label,
  value,
  note,
}: {
  tone: "door" | "work" | "neutral";
  icon: React.ReactNode;
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div className="dash-tile" data-tone={tone}>
      <span className="dash-tile-label">
        {icon}
        {label}
      </span>
      <span className="dash-tile-value">{value}</span>
      <span className="dash-tile-note">{note}</span>
    </div>
  );
}

/** Daily bars, one hue, with a light grid and a tooltip per day. */
function UsageChart({ usage, metric }: { usage: UsageDashboard; metric: Metric }) {
  const { t } = useLingui();
  const values = usage.byDay.map((day) => (metric === "cost" ? day.costUsd : day.totalTokens));
  const max = Math.max(...values, 0);
  const top = niceCeiling(max);
  const format = (value: number) => (metric === "cost" ? formatCost(value) : formatTokens(value));
  if (max === 0) {
    return <p className="dash-muted">{t`No usage in the last 30 days yet.`}</p>;
  }
  return (
    <div className="dash-chart">
      <div className="dash-chart-grid" aria-hidden>
        {[1, 0.5, 0].map((share) => (
          <span key={share} style={{ bottom: `${share * 100}%` }}>
            <em>{format(top * share)}</em>
          </span>
        ))}
      </div>
      <ol className="dash-bars">
        {usage.byDay.map((day, index) => {
          const value = values[index] ?? 0;
          const date = new Date(`${day.day}T12:00:00Z`);
          const name = date.toLocaleDateString([], { month: "short", day: "numeric" });
          return (
            <li key={day.day} className="dash-bar" aria-label={`${name}: ${format(value)}`}>
              <span
                className="dash-bar-fill"
                style={{ height: `${(value / top) * 100}%` }}
                data-empty={value === 0}
              />
              <span className="dash-tip" role="tooltip">
                <strong>{name}</strong>
                {format(value)} · {t`${day.modelCalls} calls`}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="dash-axis" aria-hidden>
        <span>{labelDay(usage.byDay[0]?.day)}</span>
        <span>{labelDay(usage.byDay[Math.floor(usage.byDay.length / 2)]?.day)}</span>
        <span>{t`Today`}</span>
      </div>
    </div>
  );
}

function labelDay(day: string | undefined): string {
  if (!day) return "";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** A round number at or above the peak, so the top grid line names a real value. */
export function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value) return step * power;
  }
  return 10 * power;
}
