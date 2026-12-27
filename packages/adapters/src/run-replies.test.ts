import { describe, expect, it } from "vitest";
import { runAllowsSilentEmpty, runReplyGuidance } from "./run-replies.js";

describe("call wrap-up replies", () => {
  it("lets the run after a call stay silent instead of posting housekeeping", () => {
    expect(runAllowsSilentEmpty("call_end")).toBe(true);
    const guidance = runReplyGuidance("call_end");
    expect(guidance).toContain("NO_RESPONSE");
    expect(guidance).toContain("never say nothing is pending");
  });
});
