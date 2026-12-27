import { plainTextFromMarkdown } from "@saygoru/core";

/** What the service worker shows. Kept small: Apple caps a push payload at 4 KB. */
export interface PushMessage {
  title: string;
  body: string;
  /** Same tag replaces the earlier notification instead of stacking another. */
  tag: string;
  /** Where a tap opens. */
  url: string;
  kind: "reply" | "question" | "call" | "missed-call" | "problem" | "takeover" | "test";
  /** Unread chats, for the app icon badge. */
  badge?: number;
  /** Calls stay on screen until handled. */
  requireInteraction?: boolean;
}

export interface PushEvent {
  id: string;
  type: string;
  threadId: string;
  botId: string;
  runId: string | null;
  payload: unknown;
}

export interface PushThread {
  botId: string | null;
  groupId: string | null;
  groupName: string | null;
}

export interface PushBot {
  name: string;
  notifyOnFinish: boolean;
}

/** Events a person would want on their lock screen. */
export const PUSH_EVENT_TYPES = [
  "thread.message.created",
  "thread.message.updated",
  "run.waiting_input",
  "run.failed",
  "computer.takeover.requested",
] as const;

const BODY_MAX = 180;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX - 1)}…` : flat;
}

/** The readable text of a message's blocks. */
export function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return clip(
    blocks
      .map((block) => {
        const item = record(block);
        if (typeof item.text === "string") return plainTextFromMarkdown(item.text);
        if (item.kind === "image") return "Sent an image";
        if (item.kind === "file" && typeof item.name === "string") return `Sent ${item.name}`;
        return "";
      })
      .filter(Boolean)
      .join(" "),
  );
}

function callBlock(blocks: unknown): Record<string, unknown> | null {
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks) {
    const item = record(block);
    if (item.kind === "call_request") return item;
  }
  return null;
}

function urlFor(thread: PushThread, botId: string): string {
  return thread.groupId ? `/app/g/${thread.groupId}` : `/app/${thread.botId ?? botId}`;
}

/**
 * The notification for one event, or null when it isn't worth a buzz. `questionRuns` are
 * runs that paused for an answer in the same batch, so their message reads as a question.
 */
export function pushMessageFor(
  event: PushEvent,
  thread: PushThread,
  bot: PushBot,
  questionRuns: ReadonlySet<string>,
): PushMessage | null {
  const payload = record(event.payload);
  const name = bot.name || "Your agent";
  const where = thread.groupName ? `${name} · ${thread.groupName}` : name;
  const url = urlFor(thread, event.botId);
  const tag = `thread:${event.threadId}`;
  const call = callBlock(payload.blocks);

  if (event.type === "thread.message.updated") {
    if (call?.status !== "missed") return null;
    return {
      kind: "missed-call",
      title: `Missed call from ${name}`,
      body: typeof call.reason === "string" ? clip(call.reason) : "Tap to call back.",
      tag: `call:${String(call.callId)}`,
      url,
    };
  }
  if (event.type === "thread.message.created") {
    if (payload.role !== "bot") return null;
    if (call) {
      if (call.status !== "ringing") return null;
      return {
        kind: "call",
        title: `${name} is calling you`,
        body: clip(String(call.opening || call.reason || "Tap to answer.")),
        tag: `call:${String(call.callId)}`,
        url,
        requireInteraction: true,
      };
    }
    // Spoken turns in a live call are heard, not read.
    if (typeof payload.clientNonce === "string" && payload.clientNonce.startsWith("call:")) {
      return null;
    }
    const body = blocksText(payload.blocks);
    if (event.runId && questionRuns.has(event.runId)) {
      return { kind: "question", title: `${where} needs your answer`, body, tag, url };
    }
    if (!body || !bot.notifyOnFinish) return null;
    return { kind: "reply", title: where, body, tag, url };
  }
  if (event.type === "run.failed") {
    const error = typeof payload.error === "string" ? clip(payload.error) : "";
    return {
      kind: "problem",
      title: `${name} hit a problem`,
      body: error || "Open the chat to see what went wrong.",
      tag,
      url,
    };
  }
  if (event.type === "computer.takeover.requested") {
    const reason = typeof payload.reason === "string" ? clip(payload.reason) : "";
    return {
      kind: "takeover",
      title: `${name} needs you on its computer`,
      body: reason || "Take over to finish a step only you can do.",
      tag: `takeover:${event.threadId}`,
      url,
      requireInteraction: true,
    };
  }
  // run.waiting_input is folded into the question message above.
  return null;
}

/** The key the web app reports for the chat on screen. */
export function threadKey(thread: PushThread): string | null {
  if (thread.groupId) return `group:${thread.groupId}`;
  return thread.botId ? `bot:${thread.botId}` : null;
}
