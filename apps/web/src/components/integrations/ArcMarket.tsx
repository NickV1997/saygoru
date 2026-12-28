import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

const marketSchema = z.object({
  venue: z.string(),
  symbol: z.string(),
  interval: z.string(),
  candles: z.array(
    z.object({
      time: z.number().int().nonnegative(),
      open: z.number(),
      high: z.number(),
      low: z.number(),
      close: z.number(),
      volume: z.number().nonnegative().nullable(),
    }),
  ),
  positions: z.array(
    z.object({
      side: z.enum(["long", "short"]),
      size: z.string(),
      entry: z.number(),
    }),
  ),
});
type Market = z.infer<typeof marketSchema>;
type Props = {
  agentId: string;
  request: (agentId: string, signal: AbortSignal, path: string) => Promise<unknown>;
};
const periods = { "5m": 300, "1h": 3600, "1d": 86400 };
const price = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
}).format;
const tone = (up: boolean) =>
  up ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400";

export function ArcMarket(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="border-y border-border py-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        <Trans>Market chart</Trans>
      </summary>
      {open && <MarketPanel {...props} />}
    </details>
  );
}

function MarketPanel({ agentId, request }: Props) {
  const { t } = useLingui();
  const [venue, setVenue] = useState("spot");
  const [symbol, setSymbol] = useState("SOL");
  const [interval, setInterval] = useState<keyof typeof periods>("1h");
  const params = new URLSearchParams({ venue, symbol, interval }).toString();
  const query = useQuery({
    queryKey: ["arc", agentId, "market", params],
    queryFn: async ({ signal }) => {
      const data = marketSchema.parse(
        await request(
          agentId,
          AbortSignal.any([signal, AbortSignal.timeout(12000)]),
          `/market?${params}`,
        ),
      );
      if (data.venue !== venue || data.symbol !== symbol || data.interval !== interval)
        throw new Error("Unexpected market");
      return data;
    },
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
    staleTime: 30000,
  });
  const last = query.data?.candles.at(-1);
  const stale = query.isStale || (last && Date.now() / 1000 > last.time + periods[interval] * 2);
  return (
    <div className="mt-3 space-y-3 text-xs tabular-nums">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t`Venue`}
          className="rounded-md border border-border bg-background p-1.5"
          value={venue}
          onChange={(e) => setVenue(e.target.value)}
        >
          <option value="spot">
            <Trans>Spot</Trans>
          </option>
          <option value="phoenix">Phoenix</option>
        </select>
        <select
          aria-label={t`Asset`}
          className="rounded-md border border-border bg-background p-1.5"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
        >
          {["SOL", "BTC", "ETH"].map((asset) => (
            <option key={asset}>{asset}</option>
          ))}
        </select>
        <div className="flex rounded-md border border-border p-0.5">
          {(["5m", "1h", "1d"] as const).map((period) => (
            <button
              type="button"
              key={period}
              aria-pressed={interval === period}
              className="rounded px-2 py-1 aria-pressed:bg-muted aria-pressed:font-bold"
              onClick={() => setInterval(period)}
            >
              {period}
            </button>
          ))}
        </div>
      </div>
      {query.isLoading && (
        <p role="status">
          <Trans>Loading market data…</Trans>
        </p>
      )}
      {query.isError || query.isPaused || (query.data && stale) ? (
        <p role="status" className="text-amber-700 dark:text-amber-400">
          {query.data ? (
            <Trans>Market data may be stale.</Trans>
          ) : (
            <Trans>Market data unavailable.</Trans>
          )}{" "}
          <button
            type="button"
            className="underline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <Trans>Retry</Trans>
          </button>
        </p>
      ) : null}
      {query.data &&
        (last ? (
          <Chart key={params} data={query.data} />
        ) : (
          <p>
            <Trans>No candles available.</Trans>
          </p>
        ))}
      {query.data && (
        <p className="text-muted-foreground">
          <Trans>Updated {new Date(query.dataUpdatedAt).toLocaleTimeString()}</Trans>
        </p>
      )}
    </div>
  );
}

function Chart({ data: { candles, positions, symbol } }: { data: Market }) {
  const { t } = useLingui();
  // Keep the inspected candle stable when the rolling window advances.
  const [time, setTime] = useState<number | null>(null);
  const last = candles[candles.length - 1]!;
  const index = candles.findIndex((c) => c.time === time);
  const current = candles[index] ?? last;
  const start = candles[0]!.open;
  const change = last.close - start;
  const high = Math.max(...candles.map((c) => c.high), ...positions.map((p) => p.entry));
  const low = Math.min(...candles.map((c) => c.low), ...positions.map((p) => p.entry));
  const maxVolume = Math.max(...candles.map((c) => c.volume ?? 0));
  const y = (value: number) => (high === low ? 85 : 10 + (150 * (high - value)) / (high - low));
  const step = 600 / candles.length;
  const width = Math.min(step * 0.72, 24);
  const x = (i: number) => (i + 0.5) * step;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <strong className="text-lg">${price(last.close)}</strong>
        <span className={tone(change >= 0)}>
          {change >= 0 ? "+" : ""}
          {price(change)} {start !== 0 && `(${((change / start) * 100).toFixed(2)}%)`}
        </span>
        <span className="text-muted-foreground">
          <Trans>Shown period</Trans>
        </span>
      </div>
      <div className="flex flex-wrap justify-between gap-1">
        <span>{new Date(current.time * 1000).toLocaleString()}</span>
        <span>
          <Trans>Volume</Trans>{" "}
          {current.volume === null
            ? "—"
            : `${current.volume.toLocaleString(undefined, { maximumFractionDigits: 8 })} ${symbol}`}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-3 font-medium">
        <span>O {price(current.open)}</span>
        <span>H {price(current.high)}</span>
        <span>L {price(current.low)}</span>
        <span>C {price(current.close)}</span>
      </div>
      <div className="flex gap-2">
        <svg
          role="img"
          aria-label={t`Candlesticks and volume`}
          className="h-[210px] min-w-0 flex-1 touch-pan-y cursor-crosshair"
          viewBox="0 0 600 210"
          preserveAspectRatio="none"
          onPointerMove={inspect}
          onPointerDown={inspect}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setTime(null);
          }}
        >
          {[10, 85, 160, 175].map((v) => (
            <path key={v} d={`M0 ${v}H600`} stroke="currentColor" opacity=".12" />
          ))}
          {candles.map((c, i) => (
            <g key={c.time} className={tone(c.close >= c.open)} fill="currentColor">
              <line
                x1={x(i)}
                x2={x(i)}
                y1={y(c.high)}
                y2={y(c.low)}
                stroke="currentColor"
                vectorEffect="non-scaling-stroke"
              />
              <rect
                x={x(i) - width / 2}
                width={width}
                y={y(Math.max(c.open, c.close))}
                height={Math.max(1, Math.abs(y(c.open) - y(c.close)))}
              />
              {c.volume !== null && maxVolume > 0 && (
                <rect
                  x={x(i) - width / 2}
                  width={width}
                  y={210 - (32 * c.volume) / maxVolume}
                  height={(32 * c.volume) / maxVolume}
                  opacity=".5"
                />
              )}
            </g>
          ))}
          {positions.map((p, i) => (
            <path
              key={i}
              className={tone(p.side === "long")}
              d={`M0 ${y(p.entry)}H600`}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeDasharray="7 4"
            />
          ))}
          <path
            d={`M${x(index < 0 ? candles.length - 1 : index)} 0V210 M0 ${y(current.close)}H600`}
            stroke="currentColor"
            opacity=".55"
            strokeDasharray="3 3"
          />
        </svg>
        <div className="flex h-[170px] flex-col justify-between text-right text-muted-foreground">
          {[high, (high + low) / 2, low].map((value, i) => (
            <span key={i}>{price(value)}</span>
          ))}
        </div>
      </div>
      <input
        className="block w-full"
        type="range"
        aria-label={t`Inspect candle`}
        aria-valuetext={new Date(current.time * 1000).toLocaleString()}
        min={0}
        max={candles.length - 1}
        value={index < 0 ? candles.length - 1 : index}
        onChange={(e) => setTime(candles[e.target.valueAsNumber]?.time ?? null)}
      />
      <div className="flex justify-between text-muted-foreground">
        <span>{new Date(candles[0]!.time * 1000).toLocaleDateString()}</span>
        <button type="button" className="underline" onClick={() => setTime(null)}>
          <Trans>Latest</Trans>
        </button>
      </div>
      {positions.map((p, i) => (
        <div key={i} className={`flex items-center gap-2 ${tone(p.side === "long")}`}>
          <span className="w-5 border-t-2 border-dashed" />
          {p.side === "long" ? <Trans>Long</Trans> : <Trans>Short</Trans>} {p.size} {symbol} ·{" "}
          <Trans>Entry</Trans> ${price(p.entry)}
        </div>
      ))}
    </div>
  );
  function inspect(event: React.PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const i = Math.floor(((event.clientX - bounds.left) / bounds.width) * candles.length);
    setTime(candles[Math.max(0, Math.min(i, candles.length - 1))]?.time ?? null);
  }
}
