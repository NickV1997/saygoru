import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  send: vi.fn(),
  speak: vi.fn(),
  onFinal: null as ((text: string) => void) | null,
  refresh: null as (() => Promise<unknown>) | null,
}));

vi.mock("./rpc.js", () => ({
  rpc: {
    threads: { get: mocks.get, send: mocks.send, head: vi.fn(), subscribe: vi.fn() },
    groups: { create: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("./tts.js", () => ({
  speaker: {
    speak: mocks.speak,
    unlock: vi.fn(),
    stop: vi.fn(),
    level: () => 0,
  },
}));
vi.mock("./dictation.js", () => ({
  dictation: {
    listen: vi.fn(async (options: { onFinal: (text: string) => void }) => {
      mocks.onFinal = options.onFinal;
    }),
    stop: vi.fn(),
    subscribe: () => () => undefined,
  },
}));
vi.mock("./monitoring", () => ({ reportClientError: vi.fn() }));
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray) => strings.join(""),
}));
vi.mock("@saygoru/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@saygoru/core")>();
  return {
    ...actual,
    runThreadSubscription: async (options: {
      loadInitial: () => Promise<unknown>;
      refresh: () => Promise<unknown>;
    }) => {
      mocks.refresh = options.refresh;
      await options.loadInitial();
      await new Promise(() => undefined);
    },
  };
});

import { endMeeting, getMeetingForTest, startMeeting } from "./team-meeting";

const members = [
  { id: "sec", name: "Cyber Security", color: "#7c7" },
  { id: "fin", name: "Financial Coach", color: "#fc3" },
];

function snapshot(messages: unknown[], activeRuns: unknown[] = []) {
  return {
    threadId: "t1",
    cursor: messages.length,
    messages,
    olderCursor: null,
    groupId: "g1",
    run: null,
    activeRuns,
  };
}

const bot = (id: string, seq: number, botId: string, text: string, runId = `run-${id}`) => ({
  id,
  threadId: "t1",
  seq,
  role: "bot",
  botId,
  runId,
  blocks: [{ kind: "text", text }],
  createdAt: new Date().toISOString(),
});

describe("team meeting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.get.mockResolvedValue(snapshot([bot("old", 3, "sec", "From before the meeting")]));
    mocks.send.mockResolvedValue({});
    mocks.speak.mockResolvedValue(undefined);
  });
  afterEach(() => {
    endMeeting();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  async function join() {
    startMeeting({ members, groupId: "g1" });
    await vi.advanceTimersByTimeAsync(2_000);
  }

  it("wakes everyone, then listens", async () => {
    await join();
    expect(getMeetingForTest()?.awake).toEqual(["sec", "fin"]);
    expect(getMeetingForTest()?.listening).toBe(true);
  });

  it("tags what the user says and sends it as a call turn", async () => {
    await join();
    mocks.onFinal?.("i wanna hear what cuber security thinks");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: "g1",
        text: "i wanna hear what @Cyber Security thinks",
        mentions: [{ kind: "bot", id: "sec" }],
        clientNonce: expect.stringMatching(/^call:/),
      }),
    );
  });

  it("greets the whole room with the first line", async () => {
    await join();
    mocks.onFinal?.("morning, let's get started");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.send.mock.calls[0]?.[0].text).toBe("@everyone morning, let's get started");
  });

  it("reads each finished reply aloud in its agent's voice, not earlier messages", async () => {
    await join();
    mocks.get.mockResolvedValue(
      snapshot(
        [
          bot("old", 3, "sec", "From before the meeting"),
          bot("a", 5, "sec", "All quiet on the network."),
          bot("b", 6, "fin", "Budget is on track.", "run-b"),
        ],
        [{ id: "run-b", botId: "fin", status: "running" }],
      ),
    );
    await mocks.refresh?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.speak).toHaveBeenCalledTimes(1);
    expect(mocks.speak).toHaveBeenCalledWith("All quiet on the network.", {
      botId: "sec",
      messageId: "a",
    });
    expect(getMeetingForTest()?.thinkingIds).toContain("fin");

    mocks.get.mockResolvedValue(
      snapshot([
        bot("a", 5, "sec", "All quiet on the network."),
        bot("b", 6, "fin", "Budget is on track.", "run-b"),
      ]),
    );
    await mocks.refresh?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.speak).toHaveBeenLastCalledWith("Budget is on track.", {
      botId: "fin",
      messageId: "b",
    });
  });
});
