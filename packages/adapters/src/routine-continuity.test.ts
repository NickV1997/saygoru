import { describe, expect, it, vi } from "vitest";
import { loadPreviousRoutineReport } from "./routine-continuity.js";

function prisma(
  runs: Array<{ id: string; completedAt: Date }>,
  messages: Array<{ runId: string; text: string }>,
) {
  return {
    run: { findMany: vi.fn(async () => runs) },
    message: {
      findMany: vi.fn(async () =>
        messages.map((message) => ({
          runId: message.runId,
          blocks: [{ kind: "text", text: message.text }],
        })),
      ),
    },
  } as never;
}

describe("loadPreviousRoutineReport", () => {
  it("gives a routine run its last report, past the quiet checks since", async () => {
    const note = await loadPreviousRoutineReport(
      prisma(
        [
          { id: "quiet", completedAt: new Date("2026-12-16T12:00:00Z") },
          { id: "loud", completedAt: new Date("2026-12-16T08:00:00Z") },
        ],
        [{ runId: "loud", text: "Two new emails from Amazon recruiting." }],
      ),
      { id: "now", routineId: "routine-1" },
    );
    expect(note).toContain("last ran at 2026-12-16T12:00:00.000Z");
    expect(note).toContain("Two new emails from Amazon recruiting.");
    expect(note).toContain("Do not save routine check results to memory");
  });

  it("says nothing for a routine's first run", async () => {
    expect(
      await loadPreviousRoutineReport(prisma([], []), { id: "now", routineId: "routine-1" }),
    ).toBeUndefined();
  });
});
