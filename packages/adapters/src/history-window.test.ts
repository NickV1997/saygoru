import { describe, expect, it } from "vitest";
import { HISTORY_WINDOW_STEP, MIN_RECENT_MESSAGES, recentHistoryWindow } from "./history-window.js";

/** Messages of roughly `tokens` estimated tokens each. */
function thread(count: number, tokens = 100) {
  return Array.from({ length: count }, (_, seq) => ({
    seq,
    content: "word ".repeat(tokens / 1.5),
  }));
}

describe("recentHistoryWindow", () => {
  it("keeps a short chat whole", () => {
    const { messages, trimmed } = recentHistoryWindow(thread(10), 8_000);
    expect(messages).toHaveLength(10);
    expect(trimmed).toBe(false);
  });

  it("keeps a long chat within the budget, starting on a step boundary", () => {
    const { messages, trimmed } = recentHistoryWindow(thread(400), 8_000);
    expect(trimmed).toBe(true);
    expect(messages.length).toBeLessThan(400);
    expect(messages[0]!.seq % HISTORY_WINDOW_STEP).toBe(0);
    expect(messages.at(-1)!.seq).toBe(399);
  });

  it("keeps the same start from turn to turn, so the prompt cache stays warm", () => {
    const all = thread(400);
    const starts = new Set<number>();
    for (let end = 380; end <= 390; end += 1) {
      starts.add(recentHistoryWindow(all.slice(0, end), 8_000).messages[0]!.seq);
    }
    // Eleven turns, at most two distinct starts: one jump, never a slide.
    expect(starts.size).toBeLessThanOrEqual(2);
  });

  it("always keeps the latest exchanges, even when they alone are over budget", () => {
    const { messages } = recentHistoryWindow(thread(40, 3_000), 8_000);
    expect(messages).toHaveLength(MIN_RECENT_MESSAGES);
    expect(messages.at(-1)!.seq).toBe(39);
  });
});
