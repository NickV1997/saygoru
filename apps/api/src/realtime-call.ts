import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { JobPublisher, RealtimeVoiceSession, RealtimeVoiceTool } from "@saygoru/adapter-kit";
import { runContinueJob } from "@saygoru/adapter-kit";
import { formatCurrentTimeInstruction } from "@saygoru/adapters";
import type { Actor, MessageBlock, ProductEvent } from "@saygoru/contracts";
import {
  callClientNonce,
  displayName,
  REPLY_STYLE,
  speechFromBlocks,
  WORKING_RUN_STATUSES,
} from "@saygoru/core";
import type { PrismaClient, ThreadEvents } from "@saygoru/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  IsolationError,
  runAsTenant,
} from "@saygoru/db";
import { getLogger } from "@saygoru/logging";
import type { Context, Hono } from "hono";
import { readBoundedBody } from "./http-body.js";
import { resolveThreadTarget, sendThreadMessage } from "./thread-target.js";
import type { VoiceDeps } from "./voice.js";
import { resolveVoiceTarget, voiceContext, voiceHttpError, voiceProviderFor } from "./voice.js";

/**
 * Live calls on a realtime voice. The voice holds the conversation and answers small talk
 * itself; anything that needs the bot's tools, memory or the user's data goes to the bot as a
 * normal turn in its chat (ask_agent). The bot works in the background while the voice stays
 * on the line: it hears the bot's progress as notes and keeps the caller posted, the way a
 * person narrates what they are doing on their screen, then gives the answer when it lands.
 * Both sides are kept in the chat with the call's nonce, so the call card and the hang-up
 * wrap-up work as they do for every call.
 */

export type RealtimeCallDeps = VoiceDeps & {
  events: ThreadEvents;
  jobs: JobPublisher;
};

const MAX_OFFER_BYTES = 64 * 1024;
/**
 * Safety net only: the reply is picked up from the thread's live events the moment the
 * run stops. Polling every 400 ms used to add up to that much dead air to every answer.
 */
const AGENT_FALLBACK_POLL_MS = 2_000;
/** Run events after which its status is worth reading again. */
const RUN_SETTLED_EVENTS = new Set([
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.waiting_input",
  "computer.takeover.requested",
  "computer.takeover.granted",
]);
const AGENT_TIMEOUT_MS = 3 * 60_000;
/** A tool call can land just before the transcript of the words that caused it. */
const TRANSCRIPT_WAIT_MS = 1_500;
const MAX_PERSONA_CHARS = 4_000;
const MAX_RESULT_CHARS = 4_000;
const MAX_NEWS_CHARS = 200;
const MAX_THOUGHT_CHARS = 600;
/** The voice just said "let me look": its first update waits at least this long. */
const FIRST_UPDATE_MS = 3_000;
/** Quiet on the line before the voice mentions what the agent is now doing. */
const UPDATE_GAP_MS = 4_500;
/** Quiet before a holding line when nothing new happened; each one waits longer. */
const HOLD_GAPS_MS = [9_000, 15_000, 25_000] as const;
/** The caller's device decides a turn once its transcript is in: updates wait it out. */
const CALLER_TURN_GRACE_MS = 2_500;
const PACE_TICK_MS = 500;
const ACTIVE_RESPONSE_ERROR = "conversation_already_has_active_response";

/** The tool result: the agent goes on in the background and the voice is free at once. */
export const AGENT_STARTED_RESULT =
  "Started. The agent is working on it in the background. Its progress and its result reach you as background notes, and you will be asked to speak when there is something to say. Until the result arrives, never say you found or did anything. If the caller talks meanwhile, chat with them normally.";

/** What the agent is up to: its reasoning, its own status line, or the tool it called. */
export type AgentNews = { text: string; kind: "thought" | "narration" | "tool" };

export function progressNote(news: AgentNews): string {
  if (news.kind === "thought") {
    return [
      `What you are thinking through right now, privately (the caller has not heard it): «${news.text}»`,
      "Share a short snippet of it out loud as one natural first-person sentence, like someone thinking aloud on the phone (for example ‘Okay, so the big story today looks like it's about…’ or ‘Hmm, I want to double-check that first.’). Do not read it word for word, do not present anything as the final answer and do not ask a question.",
    ].join("\n");
  }
  return [
    `Background progress the caller has not heard yet: ${news.text}`,
    "In one short first-person sentence, tell the caller what you are doing right now, the way a person narrates while they work (for example ‘Okay, I'm in your inbox now.’). Do not repeat an earlier update, do not guess at results and do not ask a question.",
  ].join("\n");
}

export const HOLD_NOTE =
  "Background: still working on it, nothing new yet. Say one very short, natural holding phrase that you have not used yet on this call (for example ‘Still on it.’ or ‘Bear with me, nearly there.’). Nothing else.";

export function resultNote(request: string, result: string): string {
  return [
    `Background result for the caller's request "${request}":`,
    result.slice(0, MAX_RESULT_CHARS),
    "Tell the caller now, as one natural answer in your own voice. Do not repeat what you said while working, do not restart with a greeting or a recap, and never say ‘the agent’. If something is needed from the caller, ask for it.",
  ].join("\n\n");
}

/** What the agent is doing, from its own run events, in words the voice can pass on. */
export function agentNews(event: ProductEvent): AgentNews | null {
  if (event.type === "agent.thought") {
    const text = typeof event.payload.text === "string" ? event.payload.text.trim() : "";
    if (!text) return null;
    // The newest reasoning: what the agent is thinking about now, not where it started.
    return { text: text.slice(-MAX_THOUGHT_CHARS), kind: "thought" };
  }
  if (event.type === "thread.progress") {
    const text = event.payload.narration === true ? event.payload.text : undefined;
    if (typeof text !== "string") return null;
    const note = text.trim();
    if (!note || note.length > MAX_NEWS_CHARS || /https?:|`/.test(note)) return null;
    return { text: note, kind: "narration" };
  }
  if (event.type === "agent.tool.called") {
    const name = String(event.payload.action ?? event.payload.name ?? "");
    if (!name || name === "message_user") return null;
    return { text: `Using ${name.replace(/[_-]+/g, " ").toLowerCase()}`, kind: "tool" };
  }
  return null;
}

export const ASK_AGENT_TOOL: RealtimeVoiceTool = {
  name: "ask_agent",
  description:
    "Hand the caller's request to the agent you speak for. It can use tools, apps, files, the web, memory and the caller's accounts, and it remembers past chats. Use it for anything you do not already know from this call and for anything the caller wants done. First tell the caller briefly what you will check.",
  parameters: {
    type: "object",
    properties: {
      request: { type: "string", description: "What the caller asked, in their own words." },
    },
    required: ["request"],
    additionalProperties: false,
  },
};

/**
 * Lets the live voice hang up by itself. Small talk never reaches the agent, so without
 * this a caller's "okay, bye!" got a spoken goodbye and then a line that stayed open.
 */
export const END_CALL_TOOL: RealtimeVoiceTool = {
  name: "end_call",
  description:
    "Hang up the call. Use it when the caller says goodbye or asks to hang up, or the conversation is clearly finished. The farewell is spoken as you hang up, so do not say goodbye before calling it.",
  parameters: {
    type: "object",
    properties: {
      farewell: {
        type: "string",
        description: "One short, warm goodbye sentence in the caller's language.",
      },
    },
    required: ["farewell"],
    additionalProperties: false,
  },
};

const MAX_FAREWELL_CHARS = 160;

export class RealtimeUnavailable extends Error {
  constructor() {
    super("This voice provider cannot hold a live call.");
    this.name = "RealtimeUnavailable";
  }
}

export function realtimeInstructions(input: {
  botName: string;
  userName: string;
  persona: string;
  /** The caller's IANA time zone, so the date and time need no trip to the agent. */
  timeZone?: string | null;
  now?: Date;
}): string {
  const persona = input.persona.trim().slice(0, MAX_PERSONA_CHARS);
  return [
    REPLY_STYLE,
    `You are ${input.botName}, talking with ${input.userName || "the user"} on a live voice call.`,
    persona
      ? `These are your operating instructions as an agent. Keep their personality and tone:\n${persona}`
      : "",
    "Talk like a person on the phone: warm, natural and brief, usually one to three short sentences. Never use lists, markdown or read out links.",
    "You are the voice of an agent with tools, apps, files, the web, memory and the caller's accounts, but you cannot use any of them yourself. Whenever the caller asks for something you do not already know from this call, or wants something done, call ask_agent with their request in their own words. Never claim you found, checked or did something unless ask_agent's result says so.",
    "While the agent works you may hear what it is thinking through. Share it the way a person thinks aloud on the phone, a short snippet at a time, as your own thoughts.",
    "Before calling ask_agent, always say a few words in the caller's language, such as ‘Let me look that up.’ or ‘Yeah, give me a sec.’ Keep it to a handful of words, never a full explanation, then call the tool.",
    "ask_agent returns at once while the work goes on in the background. Its progress and its result reach you later as background notes, and you are asked to speak when there is something to say: then talk like a person keeping someone company on the phone while they work, in first person and a few words at a time. You and the agent are the same person to the caller: never say ‘the agent’. Never present a guess as the result.",
    "While work is in progress you can keep chatting. If the caller asks how it is going, tell them what the latest note said. If they ask for something else, call ask_agent again.",
    "Answer greetings and small talk yourself.",
    `${formatCurrentTimeInstruction(input.now, input.timeZone)} Answer questions about the date or time yourself from this, without ask_agent.`,
    "Do not keep saying the caller's name; use it rarely, the way a person on the phone would.",
    "When the caller says goodbye or asks you to hang up, or the conversation is clearly over, call end_call with a short farewell instead of saying goodbye yourself: the farewell is spoken and the call ends. Never end the call while the caller still wants something.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Joins a call's spoken requests to the bot and keeps the caller posted while it works:
 * progress lines in the gaps, a holding phrase when nothing new happens, then the answer.
 */
export function relayRealtimeCall(
  deps: RealtimeCallDeps,
  actor: Actor,
  call: { botId: string; threadId: string; callId: string },
  session: RealtimeVoiceSession,
) {
  /** The caller's words not yet written to the chat. */
  let heard: Array<{ text: string; itemId?: string }> = [];
  /** Sounds the caller's device threw out; their transcripts may still arrive later. */
  const discarded = new Set<string>();
  let heardWaiter: (() => void) | null = null;
  /** Responses that called a tool: their spoken filler stays out of the chat. */
  const toolResponses = new Set<string>();
  const spoken = new Map<string, string>();
  let closed = false;

  /** Requests with the agent (by tool call id), and the runs already being followed. */
  const work = new Set<string>();
  const followed = new Set<string>();
  let workStartedAt = 0;
  /** The newest thing the agent did that the caller has not heard about. */
  let news: AgentNews | null = null;
  let holds = 0;

  /** Lines for the voice to say: answers in order, and at most one progress line. */
  const queue: Array<{ note: string; final: boolean }> = [];
  /** A note already added whose response.create was refused: only the ask is retried. */
  let unspoken = false;
  let asking = false;
  let responseActive = false;
  let voicePlaying = false;
  let callerSpeaking = false;
  let callerTurnUntil = 0;
  let lastVoiceAt = Date.now();
  let pacer: ReturnType<typeof setInterval> | null = null;

  /** Never over the caller, over a turn about to be answered, or over another response. */
  const lineIsClear = (final: boolean) =>
    !closed &&
    !asking &&
    !responseActive &&
    !callerSpeaking &&
    Date.now() >= callerTurnUntil &&
    // An answer may queue behind audio still playing; a progress line would only pile up.
    (final || !voicePlaying);

  const speakNext = () => {
    if (unspoken) {
      if (!lineIsClear(true)) return;
      asking = true;
      session.respond();
      return;
    }
    // Once the answer is in, a progress line about the work is stale.
    if (queue.some((line) => line.final)) {
      for (let i = queue.length - 1; i >= 0; i -= 1) if (!queue[i]?.final) queue.splice(i, 1);
    }
    const line = queue[0];
    if (!line || !lineIsClear(line.final)) return;
    queue.shift();
    session.addNote(line.note);
    asking = true;
    lastVoiceAt = Date.now();
    session.respond();
  };

  const say = (note: string, final: boolean) => {
    if (!final) {
      const stale = queue.findIndex((line) => !line.final);
      if (stale >= 0) queue.splice(stale, 1);
    }
    queue.push({ note, final });
    speakNext();
  };

  /** Fills the gaps while the agent works, at a pace a person would. */
  const pace = () => {
    speakNext();
    if (closed || (!work.size && !queue.length && !unspoken)) {
      if (pacer) clearInterval(pacer);
      pacer = null;
      return;
    }
    if (!work.size || queue.length || unspoken) return;
    const now = Date.now();
    if (now - workStartedAt < FIRST_UPDATE_MS) return;
    const quiet = now - lastVoiceAt;
    if (news && quiet >= UPDATE_GAP_MS) {
      say(progressNote(news), false);
      news = null;
      holds = 0;
      return;
    }
    const holdGap = HOLD_GAPS_MS[Math.min(holds, HOLD_GAPS_MS.length - 1)] ?? UPDATE_GAP_MS;
    if (!news && quiet >= holdGap) {
      say(HOLD_NOTE, false);
      holds += 1;
    }
  };

  const hearAgent = (event: ProductEvent) => {
    const next = agentNews(event);
    // The agent's own words about a step beat the bare name of the tool it calls next.
    if (next && (next.kind !== "tool" || !news || news.kind === "tool")) news = next;
  };

  const takeHeard = () => {
    const words = heard
      .map((entry) => entry.text)
      .join(" ")
      .trim();
    heard = [];
    return words;
  };

  const waitForHeard = async () => {
    if (heard.length) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, TRANSCRIPT_WAIT_MS);
      heardWaiter = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  };

  const record = (role: "user" | "bot", text: string) =>
    runAsTenant(actor, async () => {
      const blocks: MessageBlock[] = [{ kind: "text", text }];
      const committed = await deps.prisma.$transaction(async (tx) => {
        const message = await createThreadMessageInTransaction(tx, {
          threadId: call.threadId,
          role,
          botId: role === "bot" ? call.botId : undefined,
          markUnread: false,
          clientNonce: callClientNonce(call.callId),
          blocks,
        });
        return appendEventInTransaction(tx, {
          spaceId: actor.spaceId,
          threadId: call.threadId,
          botId: call.botId,
          type: "thread.message.created",
          payload: {
            messageId: message.id,
            seq: message.seq,
            role,
            blocks,
            callId: call.callId,
          },
        });
      });
      await deps.events.notify(call.threadId, committed.seq);
    });

  /** Hands the request to the agent and, when it answers, has the voice say so. */
  const startWork = async (toolCallId: string, request: string) => {
    if (!work.size) {
      workStartedAt = Date.now();
      news = null;
      holds = 0;
    }
    work.add(toolCallId);
    pacer ??= setInterval(pace, PACE_TICK_MS);
    let words = request.trim();
    let result: string | null;
    try {
      await waitForHeard();
      words = takeHeard() || words;
      if (!words) return;
      const cursor = await runAsTenant(actor, () => latestSeq(deps.prisma, call.threadId));
      const runId = await runAsTenant(actor, () => handTurnToBot(deps, actor, call, words));
      if (!runId) {
        result = "The agent could not take that request right now.";
      } else if (followed.has(runId)) {
        // Joined the run already being followed: its answer will cover this too.
        result = null;
      } else {
        followed.add(runId);
        try {
          result = await runAsTenant(actor, () =>
            agentReply(deps, call.threadId, runId, cursor, hearAgent),
          );
        } finally {
          followed.delete(runId);
        }
      }
    } catch (error) {
      getLogger().warn("realtime call agent turn failed", {
        reason: error instanceof Error ? error.message : String(error),
      });
      result = "The agent ran into a problem with that. Tell the caller and offer to try again.";
    } finally {
      work.delete(toolCallId);
    }
    if (result !== null && !closed) say(resultNote(words, result), true);
  };

  session.onEvent((event) => {
    if (closed) return;
    switch (event.type) {
      case "user.transcript":
        if (event.itemId && discarded.delete(event.itemId)) return;
        heard.push({ text: event.text, ...(event.itemId ? { itemId: event.itemId } : {}) });
        heardWaiter?.();
        heardWaiter = null;
        return;
      case "user.discarded": {
        const before = heard.length;
        heard = heard.filter((entry) => entry.itemId !== event.itemId);
        // Not transcribed yet: drop it when it arrives.
        if (heard.length === before) discarded.add(event.itemId);
        // Not a turn after all: nothing is about to be answered.
        callerTurnUntil = 0;
        speakNext();
        return;
      }
      case "user.speaking":
        callerSpeaking = event.speaking;
        lastVoiceAt = Date.now();
        if (!event.speaking) callerTurnUntil = Date.now() + CALLER_TURN_GRACE_MS;
        speakNext();
        return;
      case "assistant.speaking":
        voicePlaying = event.speaking;
        lastVoiceAt = Date.now();
        speakNext();
        return;
      case "response.created":
        responseActive = true;
        callerTurnUntil = 0;
        if (event.relay) {
          asking = false;
          unspoken = false;
        }
        return;
      case "tool.call": {
        toolResponses.add(event.responseId);
        if (event.name === END_CALL_TOOL.name) {
          let farewell = "";
          try {
            farewell = String(
              (JSON.parse(event.arguments) as { farewell?: unknown }).farewell ?? "",
            )
              .trim()
              .slice(0, MAX_FAREWELL_CHARS);
          } catch {
            // An unreadable farewell still ends the call; the voice picks its own words.
          }
          // The caller's device hangs up once this goodbye has been spoken.
          session.sendToolResult(
            event.callId,
            farewell
              ? `The call is ending. Say exactly this goodbye and nothing else: "${farewell}"`
              : "The call is ending. Say one short goodbye and nothing else.",
          );
          return;
        }
        if (event.name !== ASK_AGENT_TOOL.name) {
          session.sendToolResult(event.callId, "That tool does not exist.");
          return;
        }
        let request = "";
        try {
          request = String((JSON.parse(event.arguments) as { request?: unknown }).request ?? "");
        } catch {
          // The caller's transcript stands in for unreadable arguments.
        }
        // The voice already said "let me look": it stays quiet until there is news.
        session.sendToolResult(event.callId, AGENT_STARTED_RESULT, { respond: false });
        void startWork(event.callId, request);
        return;
      }
      case "assistant.transcript":
        spoken.set(event.responseId, event.text);
        return;
      case "response.done": {
        responseActive = false;
        lastVoiceAt = Date.now();
        const text = spoken.get(event.responseId);
        spoken.delete(event.responseId);
        speakNext();
        if (toolResponses.delete(event.responseId)) return;
        // Updates and answers about the agent's work: the chat already has its reply.
        if (event.relay) return;
        // Small talk the voice answered itself: keep both sides in the chat, in order.
        const words = takeHeard();
        void (async () => {
          if (words) await record("user", words);
          if (text) await record("bot", text);
        })().catch((error: unknown) => {
          getLogger().warn("realtime call transcript not saved", {
            reason: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      case "error":
        // Our ask raced another response: the note is in, so ask again once it ends.
        if (event.code === ACTIVE_RESPONSE_ERROR && asking) {
          asking = false;
          unspoken = true;
          responseActive = true;
          return;
        }
        getLogger().warn("realtime call error", { reason: event.message });
        return;
      case "closed":
        closed = true;
        if (pacer) clearInterval(pacer);
        pacer = null;
        heardWaiter?.();
        return;
    }
  });
}

/**
 * The caller's words become the bot's turn: the answer to a question it is waiting on, or a
 * message in its chat (joining a run already in progress). Returns the run that will reply.
 */
async function handTurnToBot(
  deps: RealtimeCallDeps,
  actor: Actor,
  call: { botId: string; threadId: string; callId: string },
  words: string,
): Promise<string | null> {
  const waiting = await deps.prisma.run.findFirst({
    where: { threadId: call.threadId, botId: call.botId, status: "waiting_input" },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (waiting) {
    const asks = await deps.prisma.message.findMany({
      where: { threadId: call.threadId, runId: waiting.id, role: "bot" },
      orderBy: { seq: "desc" },
      select: { id: true, blocks: true },
      take: 5,
    });
    const ask = asks.find((message) =>
      (message.blocks as MessageBlock[]).some(
        (block) => block.kind === "ask" && block.status !== "answered",
      ),
    );
    if (ask) {
      const answered = await deps.events.answerRunInput({
        spaceId: actor.spaceId,
        threadId: call.threadId,
        runId: waiting.id,
        messageId: ask.id,
        answeredByUserId: actor.userId,
        answer: words,
        clientNonce: callClientNonce(call.callId),
      });
      if (answered) {
        await deps.jobs.enqueue(runContinueJob(waiting.id)).catch((error: unknown) => {
          getLogger().error("realtime call answer enqueue", error);
        });
        return waiting.id;
      }
    }
  }
  const target = await resolveThreadTarget(deps.prisma, actor, { botId: call.botId });
  const sent = await sendThreadMessage(deps, actor, target, {
    text: words,
    clientNonce: callClientNonce(call.callId),
  });
  return "runIds" in sent ? (sent.runIds[0] ?? null) : null;
}

/** The thread's newest event, so following it from here misses nothing the turn causes. */
async function latestSeq(prisma: PrismaClient, threadId: string): Promise<number> {
  const last = await prisma.event.findFirst({
    where: { threadId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  return last?.seq ?? 0;
}

/**
 * Waits for the run to stop, woken by the thread's own events rather than a timer, then
 * reads what the bot said in it.
 */
async function agentReply(
  deps: RealtimeCallDeps,
  threadId: string,
  runId: string,
  cursor: number,
  /** Each of the run's events as it happens, so the voice can say what the agent is doing. */
  onActivity?: (event: ProductEvent) => void,
): Promise<string> {
  const { prisma } = deps;
  const active: readonly string[] = WORKING_RUN_STATUSES;
  let status = "queued";
  const settled = new AbortController();
  const read = async () => {
    const run = await prisma.run.findUnique({ where: { id: runId }, select: { status: true } });
    status = run?.status ?? "failed";
    if (!active.includes(status)) settled.abort();
  };
  const timeout = setTimeout(() => settled.abort(), AGENT_TIMEOUT_MS);
  const fallback = setInterval(() => void read().catch(() => undefined), AGENT_FALLBACK_POLL_MS);
  void (async () => {
    try {
      for await (const event of deps.events.follow(threadId, cursor, settled.signal)) {
        if (event.runId === runId) {
          onActivity?.(event);
          if (RUN_SETTLED_EVENTS.has(event.type)) await read();
        }
        if (settled.signal.aborted) return;
      }
    } catch {
      // Following stopped (aborted or the feed failed): the fallback poll still settles it.
    }
  })();
  try {
    await read();
    if (!settled.signal.aborted) {
      await new Promise<void>((resolve) =>
        settled.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    }
  } finally {
    clearTimeout(timeout);
    clearInterval(fallback);
    settled.abort();
  }
  const messages = await prisma.message.findMany({
    where: { runId, role: "bot" },
    orderBy: { seq: "asc" },
    select: { blocks: true },
  });
  const said = messages
    .map((message) => speechFromBlocks(message.blocks as MessageBlock[]))
    .filter(Boolean)
    .join("\n")
    .trim();
  if (active.includes(status)) {
    return said
      ? `The agent is still working. So far it said: ${said}`
      : "The agent is still working on it and will post the result in the chat.";
  }
  if (status === "waiting_takeover") {
    return `The agent needs the caller to take over the computer on screen: ${said}`;
  }
  if (status === "waiting_input") {
    return `The agent needs an answer from the caller before it can continue: ${said}`;
  }
  if (status === "failed") return "The agent could not finish that.";
  return said || "The agent finished without saying anything.";
}

export async function startRealtimeCall(
  deps: RealtimeCallDeps,
  actor: Actor,
  input: { botId: string; callId: string; sdp: string },
): Promise<string> {
  const target = await resolveThreadTarget(deps.prisma, actor, { botId: input.botId });
  if (target.kind !== "bot") throw new IsolationError();
  const voice = await resolveVoiceTarget(deps, actor, { botId: input.botId });
  const provider = await voiceProviderFor(deps, actor, voice.cred.provider);
  if (!provider.describe().capabilities.realtime || !provider.startRealtime) {
    throw new RealtimeUnavailable();
  }
  const [bot, user] = await Promise.all([
    deps.prisma.bot.findFirst({
      where: { id: input.botId, spaceId: actor.spaceId, userId: actor.userId },
      select: { name: true, instructions: true },
    }),
    deps.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { name: true, timezone: true },
    }),
  ]);
  if (!bot) throw new IsolationError();
  const call = await provider.startRealtime(
    {
      apiKey: voice.apiKey,
      sdpOffer: input.sdp,
      voiceId: voice.voiceId,
      instructions: realtimeInstructions({
        botName: bot.name,
        userName: displayName(user?.name, ""),
        persona: bot.instructions,
        timeZone: user?.timezone,
      }),
      tools: [ASK_AGENT_TOOL, END_CALL_TOOL],
      safetyIdentifier: createHash("sha256").update(actor.userId).digest("hex"),
    },
    // The call outlives this request; only the provider's own deadlines bound its setup.
    voiceContext(actor),
  );
  relayRealtimeCall(
    deps,
    actor,
    { botId: input.botId, threadId: target.threadId, callId: input.callId },
    call.session,
  );
  return call.sdpAnswer;
}

export function mountRealtimeCallRoutes(
  app: Hono,
  deps: RealtimeCallDeps,
  authenticate: (c: Context) => Promise<Actor | null>,
) {
  app.post("/api/voice/realtime", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const raw = await readBoundedBody(c.req.raw, MAX_OFFER_BYTES);
    if (raw === null) return c.json({ error: "Request body is too large." }, 413);
    let body: { botId?: unknown; callId?: unknown; sdp?: unknown } = {};
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      // Validated below.
    }
    const botId = typeof body.botId === "string" ? body.botId : "";
    const callId = typeof body.callId === "string" ? body.callId : "";
    const sdp = typeof body.sdp === "string" ? body.sdp : "";
    if (!botId || !/^[\w-]{1,100}$/.test(callId) || !sdp.trim()) {
      return c.json({ error: "A bot, call id and WebRTC offer are required." }, 400);
    }
    try {
      const answer = await runAsTenant(actor, () =>
        startRealtimeCall(deps, actor, { botId, callId, sdp }),
      );
      return new Response(answer, {
        headers: { "content-type": "application/sdp", "cache-control": "no-store" },
      });
    } catch (error) {
      if (error instanceof RealtimeUnavailable) {
        return c.json({ error: error.message, code: "REALTIME_UNAVAILABLE" }, 409);
      }
      return voiceHttpError(c, error instanceof ORPCError ? error : error);
    }
  });
}
