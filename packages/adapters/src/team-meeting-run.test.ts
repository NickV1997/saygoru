import { describe, expect, it } from "vitest";
import { TEAM_MEETING_INSTRUCTION, voiceCallInstruction } from "./run-instructions.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";

const options = {
  graphicalToolsAllowed: true,
  trigger: "user",
  semanticMemoryEnabled: true,
  cloudAgentEnabled: true,
  historyRetrievalEnabled: true,
  messagingChannelRun: false,
  voiceCall: true,
} as const;

describe("team meeting runs", () => {
  it("lets an agent hang up its own call but not a team meeting", () => {
    const names = (groupId: string | null) =>
      selectBuiltinToolsForRun({ ...options, groupId }).map((tool) => tool.name);
    expect(names(null)).toContain("end_call");
    expect(names("group-1")).not.toContain("end_call");
  });

  it("tells agents in a meeting to speak only for themselves", () => {
    expect(voiceCallInstruction(undefined, true)).toBe(TEAM_MEETING_INSTRUCTION);
    expect(voiceCallInstruction(undefined, false)).toContain("end_call");
  });
});
