import { describe, expect, it } from "vitest";
import { tallyUsage, usageDashboardSince } from "./usage-dashboard.js";

const now = new Date("2026-12-08T15:00:00Z");
const row = (botId: string | null, tokens: number, cost: number | null, at: string) => ({
  botId,
  totalTokens: tokens,
  inputTokens: null,
  outputTokens: null,
  costUsd: cost,
  createdAt: new Date(at),
});

describe("tallyUsage", () => {
  it("totals by agent and by day, keeping unpriced calls out of the cost", () => {
    const result = tallyUsage(
      [
        row("a", 1000, 0.02, "2026-12-08T10:00:00Z"),
        row("a", 500, null, "2026-12-07T10:00:00Z"),
        row("b", 3000, 0.09, "2026-12-07T11:00:00Z"),
        row(null, 10, 0.001, "2026-12-01T00:00:00Z"),
      ],
      now,
      7,
    );
    expect(result.totals).toEqual({
      totalTokens: 4510,
      costUsd: expect.closeTo(0.111, 6),
      unpricedCalls: 1,
      modelCalls: 4,
    });
    expect(result.byBot.map((bot) => bot.botId)).toEqual(["b", "a", null]);
    expect(result.byBot[1]).toMatchObject({ totalTokens: 1500, unpricedCalls: 1, modelCalls: 2 });
    expect(result.byDay).toHaveLength(7);
    expect(result.byDay[0]?.day).toBe("2026-12-02");
    expect(result.byDay.at(-1)).toMatchObject({ day: "2026-12-08", totalTokens: 1000 });
    expect(result.byDay.at(-2)).toMatchObject({ day: "2026-12-07", totalTokens: 3500 });
  });

  it("adds input and output when a call has no total", () => {
    const result = tallyUsage(
      [
        {
          botId: "a",
          totalTokens: null,
          inputTokens: 40,
          outputTokens: 2,
          costUsd: 0,
          createdAt: now,
        },
      ],
      now,
      1,
    );
    expect(result.totals.totalTokens).toBe(42);
  });

  it("starts the window at midnight UTC", () => {
    expect(usageDashboardSince(now, 7).toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });
});
