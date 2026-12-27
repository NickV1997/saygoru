import { describe, expect, it } from "vitest";
import { AWAKE_QUIRKS, pickQuirk, SLEEPING_QUIRKS } from "./logo-avatar-quirks.js";

describe("pickQuirk", () => {
  it("never repeats the last quirk", () => {
    let previous: string | undefined;
    for (let i = 0; i < 500; i += 1) {
      const quirk = pickQuirk(AWAKE_QUIRKS, previous);
      expect(quirk.name).not.toBe(previous);
      previous = quirk.name;
    }
  });

  it("reaches every quirk, with small moves more often than big ones", () => {
    const seen = new Map<string, number>();
    for (let i = 0; i < 20_000; i += 1) {
      const name = pickQuirk(AWAKE_QUIRKS, undefined).name;
      seen.set(name, (seen.get(name) ?? 0) + 1);
    }
    expect(seen.size).toBe(AWAKE_QUIRKS.length);
    expect(seen.get("look-around")!).toBeGreaterThan(seen.get("spin")! * 4);
  });

  it("only dreams while asleep", () => {
    const names = new Set(SLEEPING_QUIRKS.map((quirk) => quirk.name));
    expect(names.has(pickQuirk(SLEEPING_QUIRKS, undefined).name)).toBe(true);
  });
});
