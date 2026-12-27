import type { RealtimeVoiceEvent, RealtimeVoiceSession } from "@saygoru/adapter-kit";
import type { Actor } from "@saygoru/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RealtimeCallDeps } from "./realtime-call.js";
import {
  AGENT_STARTED_RESULT,
  agentNews,
  END_CALL_TOOL,
  HOLD_NOTE,
  progressNote,
  realtimeInstructions,
  relayRealtimeCall,
} from "./realtime-call.js";
import { sendThreadMessage } from "./thread-target.js";

vi.mock("@saygoru/db", async (original) => ({
  ...(await original<typeof import("@saygoru/db")>()),
  runAsTenant: (_actor: unknown, fn: () => unknown) => fn(),
  createThreadMessageInTransaction: vi.fn(async (_tx: unknown, input: { role: string }) => ({
    id: `msg_${input.role}`,
    seq: 1,
  })),
  appendEventInTransaction: vi.fn(async () => ({ seq: 7 })),
}));

vi.mock("./thread-target.js", () => ({
  resolveThreadTarget: vi.fn(async () => ({ kind: "bot", threadId: "thread_1" })),
  sendThreadMessage: vi.fn(async () => ({ eventSeq: 1, runIds: ["run_1"] })),
}));

const actor = { userId: "user_1", spaceId: "space_1" } as Actor;
const call = { botId: "bot_1", threadId: "thread_1", callId: "call1" };

function fakeSession() {
  let listener: (event: RealtimeVoiceEvent) => void = () => undefined;
  const session: RealtimeVoiceSession = {
    onEvent: (fn) => {
      listener = fn;
    },
    sendToolResult: vi.fn(),
    addNote: vi.fn(),
    respond: vi.fn(),
    close: vi.fn(),
  };
  const notes = () => vi.mocked(session.addNote).mock.calls.map(([note]) => note);
  return { session, notes, emit: (event: RealtimeVoiceEvent) => listener(event) };
}

/** Runs the agent turn by hand: its events, then its completion. */
function controlledRun(deps: RealtimeCallDeps) {
  let status = "running";
  const queued: Array<Record<string, unknown>> = [];
  let wake: () => void = () => undefined;
  const follow = vi.fn(async function* () {
    while (true) {
      while (queued.length) {
        const event = queued.shift()!;
        if (event.type === "run.completed") status = "completed";
        yield event;
        if (status === "completed") return;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  });
  (deps.events as unknown as { follow: typeof follow }).follow = follow;
  vi.mocked(deps.prisma.run.findUnique).mockImplementation((async () => ({
    status,
  })) as unknown as typeof deps.prisma.run.findUnique);
  return {
    follow,
    push(event: Record<string, unknown>) {
      queued.push({ runId: "run_1", seq: 9, payload: {}, ...event });
      wake();
    },
  };
}

function askAgent(emit: (event: RealtimeVoiceEvent) => void, text: string, id = "fc_1") {
  emit({ type: "user.transcript", text });
  emit({
    type: "tool.call",
    responseId: `resp_${id}`,
    callId: id,
    name: "ask_agent",
    arguments: JSON.stringify({ request: text }),
  });
  // The voice's "let me look" finishes playing.
  emit({ type: "response.done", responseId: `resp_${id}`, relay: false });
}

function fakeDeps(reply: string) {
  const notify = vi.fn(async () => undefined);
  const deps = {
    prisma: {
      run: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => ({ status: "completed" })),
      },
      message: {
        findMany: vi.fn(async () => [{ blocks: [{ kind: "text", text: reply }] }]),
      },
      event: { findFirst: vi.fn(async () => ({ seq: 3 })) },
      $transaction: (fn: (tx: unknown) => unknown) => fn({}),
    },
    events: {
      notify,
      follow: async function* () {
        // No live events: completed runs settle on the first status read.
      },
    },
    jobs: { enqueue: vi.fn() },
  } as unknown as RealtimeCallDeps;
  return { deps, notify };
}

describe("relayRealtimeCall", () => {
  it("lets the live voice hang up with a spoken goodbye, without involving the agent", async () => {
    const { deps } = fakeDeps("unused");
    vi.mocked(sendThreadMessage).mockClear();
    const { session, emit } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);

    emit({ type: "user.transcript", text: "Okay that's all, bye!" });
    emit({
      type: "tool.call",
      responseId: "resp_bye",
      callId: "fc_bye",
      name: "end_call",
      arguments: '{"farewell":"Talk soon, have a great night!"}',
    });

    expect(session.sendToolResult).toHaveBeenCalledWith(
      "fc_bye",
      expect.stringContaining('"Talk soon, have a great night!"'),
    );
    expect(sendThreadMessage).not.toHaveBeenCalled();
  });

  it("offers the voice its own hang-up tool", () => {
    expect(END_CALL_TOOL.name).toBe("end_call");
    expect(realtimeInstructions({ botName: "Ada", userName: "Nick", persona: "" })).toContain(
      "end_call",
    );
  });

  it("frees the voice at once and has it say the answer the moment the run completes", async () => {
    const { deps } = fakeDeps("Your flight is on time.");
    const run = controlledRun(deps);
    const { session, emit, notes } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);

    askAgent(emit, "Is my flight on time?", "fc_9");
    expect(session.sendToolResult).toHaveBeenCalledWith("fc_9", AGENT_STARTED_RESULT, {
      respond: false,
    });
    await vi.waitFor(() => expect(run.follow).toHaveBeenCalled());
    expect(session.respond).not.toHaveBeenCalled();

    const started = Date.now();
    run.push({ type: "run.completed" });
    await vi.waitFor(() => expect(session.respond).toHaveBeenCalledOnce());
    expect(notes().at(-1)).toContain("Your flight is on time.");
    expect(notes().at(-1)).toContain('"Is my flight on time?"');
    // Well under the fallback poll: the event, not a timer, delivered the reply.
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("hands the caller's words to the bot as a turn in its chat", async () => {
    const { deps } = fakeDeps("You have three new emails.");
    const { session, emit, notes } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);

    askAgent(emit, "Any new mail?");

    await vi.waitFor(() => expect(notes().at(-1)).toContain("You have three new emails."));
    expect(sendThreadMessage).toHaveBeenCalledWith(
      deps,
      actor,
      expect.anything(),
      expect.objectContaining({
        text: "Any new mail?",
        clientNonce: expect.stringMatching(/^call:call1:/),
      }),
    );
  });

  it("keeps the caller posted on what the agent is doing while it works", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = fakeDeps("Lunch with Sam at noon.");
      const run = controlledRun(deps);
      const { session, emit, notes } = fakeSession();
      relayRealtimeCall(deps, actor, call, session);
      askAgent(emit, "What's on my calendar?");
      await vi.advanceTimersByTimeAsync(1_600);
      await vi.waitFor(() => expect(run.follow).toHaveBeenCalled());

      run.push({
        type: "thread.progress",
        payload: { narration: true, text: "Checking your calendar for today" },
      });
      run.push({ type: "agent.tool.called", payload: { name: "GOOGLECALENDAR_FIND_EVENT" } });
      // Not straight after "let me look": the first update waits for a natural gap.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(session.respond).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(session.respond).toHaveBeenCalledOnce();
      // The agent's own words, not the bare tool name that followed them.
      expect(notes().at(-1)).toContain("Checking your calendar for today");
      emit({ type: "response.created", responseId: "upd_1", relay: true });
      emit({ type: "response.done", responseId: "upd_1", relay: true });

      // Nothing new for a while: one holding line, not a stream of them.
      await vi.advanceTimersByTimeAsync(9_500);
      expect(notes().at(-1)).toBe(HOLD_NOTE);
      emit({ type: "response.created", responseId: "upd_2", relay: true });
      emit({ type: "response.done", responseId: "upd_2", relay: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(session.respond).toHaveBeenCalledTimes(2);

      run.push({ type: "run.completed" });
      await vi.advanceTimersByTimeAsync(100);
      expect(notes().at(-1)).toContain("Lunch with Sam at noon.");
      // Spoken updates are not chat messages: the agent's reply already is one.
      expect(deps.events.notify).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never speaks over the caller, and waits out a turn about to be answered", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = fakeDeps("Done.");
      const run = controlledRun(deps);
      const { session, emit } = fakeSession();
      relayRealtimeCall(deps, actor, call, session);
      askAgent(emit, "Book it");
      await vi.advanceTimersByTimeAsync(1_600);
      await vi.waitFor(() => expect(run.follow).toHaveBeenCalled());

      emit({ type: "user.speaking", speaking: true });
      run.push({ type: "run.completed" });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(session.respond).not.toHaveBeenCalled();
      emit({ type: "user.speaking", speaking: false });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(session.respond).not.toHaveBeenCalled();
      // The caller's turn got its own answer; ours follows once that ends.
      emit({ type: "response.created", responseId: "chat", relay: false });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(session.respond).not.toHaveBeenCalled();
      emit({ type: "response.done", responseId: "chat", relay: false });
      expect(session.respond).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks again when its response raced another one", async () => {
    const { deps } = fakeDeps("Sent.");
    const { session, emit, notes } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);
    askAgent(emit, "Send it");
    await vi.waitFor(() => expect(session.respond).toHaveBeenCalledOnce());

    emit({
      type: "error",
      message: "busy",
      code: "conversation_already_has_active_response",
    });
    emit({ type: "response.done", responseId: "other", relay: false });
    expect(session.respond).toHaveBeenCalledTimes(2);
    // The note itself went in once.
    expect(notes()).toHaveLength(1);
  });

  it("keeps small talk the voice answered itself in the chat", async () => {
    const { deps, notify } = fakeDeps("");
    const { session, emit } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);

    emit({ type: "user.transcript", text: "Hey there" });
    emit({ type: "assistant.transcript", responseId: "resp_2", text: "Hi! How can I help?" });
    emit({ type: "response.done", responseId: "resp_2", relay: false });

    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const { createThreadMessageInTransaction } = await import("@saygoru/db");
    expect(
      vi.mocked(createThreadMessageInTransaction).mock.calls.map(([, input]) => input),
    ).toEqual([
      expect.objectContaining({ role: "user", blocks: [{ kind: "text", text: "Hey there" }] }),
      expect.objectContaining({
        role: "bot",
        blocks: [{ kind: "text", text: "Hi! How can I help?" }],
      }),
    ]);
  });
});

describe("relayRealtimeCall discarded sounds", () => {
  it("keeps words the caller's device threw out (someone nearby) out of the chat", async () => {
    const { deps, notify } = fakeDeps("");
    const { session, emit } = fakeSession();
    relayRealtimeCall(deps, actor, call, session);
    const { createThreadMessageInTransaction } = await import("@saygoru/db");
    vi.mocked(createThreadMessageInTransaction).mockClear();

    // One stranger heard before its delete, one whose transcript lands after it.
    emit({ type: "user.transcript", text: "Coffee's ready!", itemId: "far_1" });
    emit({ type: "user.discarded", itemId: "far_1" });
    emit({ type: "user.discarded", itemId: "far_2" });
    emit({ type: "user.transcript", text: "Excuse me", itemId: "far_2" });
    emit({ type: "user.transcript", text: "What's on today?", itemId: "turn" });
    emit({ type: "assistant.transcript", responseId: "resp_3", text: "Two meetings." });
    emit({ type: "response.done", responseId: "resp_3", relay: false });

    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    expect(
      vi.mocked(createThreadMessageInTransaction).mock.calls.map(([, input]) => input.blocks),
    ).toEqual([
      [{ kind: "text", text: "What's on today?" }],
      [{ kind: "text", text: "Two meetings." }],
    ]);
  });
});

describe("agent news", () => {
  it("passes on the agent's latest reasoning as something to think aloud", () => {
    const news = agentNews({
      type: "agent.thought",
      runId: "run_1",
      payload: { text: "The user wants today's top headline, so I should search the news." },
    } as never);
    expect(news).toEqual({
      kind: "thought",
      text: "The user wants today's top headline, so I should search the news.",
    });
    expect(progressNote(news!)).toContain("thinking aloud");
    expect(agentNews({ type: "agent.thought", payload: { text: "  " } } as never)).toBeNull();
  });

  it("lets the voice answer the date itself", () => {
    const text = realtimeInstructions({
      botName: "Ada",
      userName: "Nick",
      persona: "",
      timeZone: "Pacific/Auckland",
      now: new Date("2026-12-16T20:00:00Z"),
    });
    expect(text).toContain("2026-12-17");
    expect(text).toContain("without ask_agent");
  });
});

describe("realtimeInstructions", () => {
  it("speaks as the bot and keeps its persona", () => {
    const text = realtimeInstructions({ botName: "Ada", userName: "Sam", persona: "Dry humor." });
    expect(text).toMatch(/^Keep replies as short as possible/);
    expect(text).toContain("You are Ada");
    expect(text).toContain("Dry humor.");
    expect(text).toContain("ask_agent");
  });
});
