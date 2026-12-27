import { describe, expect, it } from "vitest";
import {
  isAgedStuckWork,
  isStuckWorkStatus,
  STUCK_WORK_AGED_AFTER_MS,
  STUCK_WORK_EXPIRE_AFTER_MS,
  stuckWorkExpireAfterMs,
  stuckWorkStatusMessage,
  stuckWorkStatusMessages,
  TAKEOVER_WAIT_EXPIRE_AFTER_MS,
} from "./stuck-work.js";

describe("stuck work age", () => {
  it("cancels human waits at the long limit and takeovers after half an hour", () => {
    expect(stuckWorkExpireAfterMs("waiting_input")).toBe(STUCK_WORK_EXPIRE_AFTER_MS);
    expect(stuckWorkExpireAfterMs("queued")).toBe(STUCK_WORK_EXPIRE_AFTER_MS);
    expect(stuckWorkExpireAfterMs("waiting_takeover")).toBe(TAKEOVER_WAIT_EXPIRE_AFTER_MS);
  });

  it("treats only queued and human waits as stuck", () => {
    expect(isStuckWorkStatus("queued")).toBe(true);
    expect(isStuckWorkStatus("waiting_input")).toBe(true);
    expect(isStuckWorkStatus("waiting_takeover")).toBe(true);
    expect(isStuckWorkStatus("running")).toBe(false);
    expect(isAgedStuckWork("queued", new Date(Date.now() - STUCK_WORK_AGED_AFTER_MS))).toBe(true);
    expect(isAgedStuckWork("running", new Date(0))).toBe(false);
    expect(isAgedStuckWork("queued", "not-a-date")).toBe(false);
  });

  it("uses a distinct status line for each wait", () => {
    const messages = [...stuckWorkStatusMessages()];
    expect(new Set(messages).size).toBe(messages.length);
    expect(stuckWorkStatusMessage("waiting_takeover")).toMatch(/screen/);
  });
});
