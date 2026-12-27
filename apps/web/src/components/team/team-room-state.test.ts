import type { Bot } from "@saygoru/contracts";
import { describe, expect, it } from "vitest";
import { isMorningVisit, roomMood } from "./team-room-state";

const now = Date.parse("2026-12-08T09:00:00Z");
const bot = (fields: Partial<Bot>) =>
  ({
    status: "idle",
    runErrorId: null,
    unread: false,
    preview: "",
    updatedAt: new Date(now - 60_000).toISOString(),
    incomingCall: null,
    ...fields,
  }) as Bot;

describe("roomMood", () => {
  it("puts what needs the user first", () => {
    expect(roomMood(bot({ status: "waiting_input", unread: true, preview: "hi" }), now)).toBe(
      "needs-you",
    );
    expect(roomMood(bot({ status: "running" }), now)).toBe("working");
    expect(roomMood(bot({ runErrorId: "run_1" }), now)).toBe("trouble");
    expect(roomMood(bot({ unread: true, preview: "Done!" }), now)).toBe("news");
  });

  it("naps after two quiet hours", () => {
    expect(roomMood(bot({ updatedAt: new Date(now - 3 * 3_600_000).toISOString() }), now)).toBe(
      "napping",
    );
    expect(roomMood(bot({}), now)).toBe("around");
  });
});

describe("isMorningVisit", () => {
  it("wakes the team once, on the first visit of a morning", () => {
    const nine = new Date(2026, 11, 8, 9);
    expect(isMorningVisit(nine, null)).toBe(true);
    expect(isMorningVisit(nine, "2026-12-7")).toBe(true);
    expect(isMorningVisit(nine, "2026-12-8")).toBe(false);
    expect(isMorningVisit(new Date(2026, 11, 8, 15), null)).toBe(false);
  });
});

describe("sinceLabel", () => {
  it("says how long ago, briefly", async () => {
    const { sinceLabel } = await import("./team-room-state");
    const now = Date.parse("2026-12-08T12:00:00Z");
    expect(sinceLabel("2026-12-08T11:59:50Z", now)).toBe("now");
    expect(sinceLabel("2026-12-08T11:56:00Z", now)).toBe("4m");
    expect(sinceLabel("2026-12-08T09:00:00Z", now)).toBe("3h");
    expect(sinceLabel("2026-12-05T12:00:00Z", now)).toBe("3d");
  });
});
