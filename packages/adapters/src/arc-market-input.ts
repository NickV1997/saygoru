import { ArcMarketInput, arcMarket } from "@saygoru/contracts";
import { z } from "zod";

export { ArcMarketInput };
// Presentation belongs to the chat, never the signed market request.
export const ArcMarketToolInput = ArcMarketInput.extend({ chart: z.boolean().optional() });

export function marketChart(input: ArcMarketInput, result: unknown) {
  const { venue, symbol, interval, candles } = arcMarket.parse(result);
  if (venue !== input.venue || symbol !== input.symbol || interval !== input.interval)
    throw new Error("Unexpected market");
  const source = venue === "phoenix" ? "Phoenix" : "Coinbase Exchange";
  const last = new Date(candles.at(-1)!.time * 1000).toISOString();
  return {
    kind: "chart" as const,
    name: `${symbol}-${venue}-${interval}`,
    spec: {
      title: `${symbol}/USD · ${source} · ${interval} · ${last.slice(0, 16).replace("T", " ")} UTC`,
      x: { type: "utc", label: "UTC", ticks: 5 },
      y: { label: "USD", grid: true, zero: false },
      marginLeft: 68,
      color: { type: "identity" },
      marks: [
        { type: "ruleX", options: { x: "time", y1: "low", y2: "high", stroke: "color" } },
        { type: "ruleX", options: { x: "time", y1: "open", y2: "close", stroke: "color", strokeWidth: 3, tip: true } },
      ],
    },
    // No wallet information or arbitrary response fields in the published message.
    data: candles.map(c => ({ ...c, time: c.time * 1000, color: c.close >= c.open ? "#059669" : "#e11d48" })),
  };
}
