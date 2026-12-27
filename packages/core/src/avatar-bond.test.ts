import { describe, expect, it } from "vitest";
import { bondLevel } from "./avatar-bond.js";

describe("bondLevel", () => {
  it("grows with conversation and tops out", () => {
    expect([0, 9, 10, 49, 50, 150, 399, 400, 10_000].map(bondLevel)).toEqual([
      0, 0, 1, 1, 2, 3, 3, 4, 4,
    ]);
  });
});
