import { describe, expect, it } from "vitest";
import { pushMessageFor, threadKey } from "./messages.js";

const dm = { botId: "b1", groupId: null, groupName: null };
const group = { botId: null, groupId: "g1", groupName: "Launch" };
const bot = { name: "Cyber Security", notifyOnFinish: true };
const event = (type: string, payload: unknown, runId: string | null = "r1") => ({
  id: "e1",
  type,
  threadId: "t1",
  botId: "b1",
  runId,
  payload,
});
const text = (value: string) => ({ role: "bot", blocks: [{ kind: "text", text: value }] });

describe("pushMessageFor", () => {
  it("shows a reply as the agent's words, linking to its chat", () => {
    expect(
      pushMessageFor(
        event("thread.message.created", text("**Done.** Patched it")),
        dm,
        bot,
        new Set(),
      ),
    ).toEqual({
      kind: "reply",
      title: "Cyber Security",
      body: "Done. Patched it",
      tag: "thread:t1",
      url: "/app/b1",
    });
  });

  it("names the group and links to it", () => {
    const message = pushMessageFor(
      event("thread.message.created", text("hi")),
      group,
      bot,
      new Set(),
    );
    expect(message).toMatchObject({ title: "Cyber Security · Launch", url: "/app/g/g1" });
  });

  it("turns a message that paused for an answer into a question", () => {
    const message = pushMessageFor(
      event("thread.message.created", text("Which repo?")),
      dm,
      bot,
      new Set(["r1"]),
    );
    expect(message).toMatchObject({ kind: "question", title: "Cyber Security needs your answer" });
  });

  it("respects the agent's own notify switch for replies, but not for questions", () => {
    const quiet = { ...bot, notifyOnFinish: false };
    expect(
      pushMessageFor(event("thread.message.created", text("hi")), dm, quiet, new Set()),
    ).toBeNull();
    expect(
      pushMessageFor(event("thread.message.created", text("hi?")), dm, quiet, new Set(["r1"])),
    ).not.toBeNull();
  });

  it("rings for a call and reports a missed one under the same tag", () => {
    const blocks = (status: string) => [
      {
        kind: "call_request",
        callId: "c1",
        reason: "Server down",
        opening: "Hey, quick one",
        status,
      },
    ];
    expect(
      pushMessageFor(
        event("thread.message.created", { role: "bot", blocks: blocks("ringing") }),
        dm,
        bot,
        new Set(),
      ),
    ).toMatchObject({
      kind: "call",
      title: "Cyber Security is calling you",
      body: "Hey, quick one",
      tag: "call:c1",
      requireInteraction: true,
    });
    expect(
      pushMessageFor(
        event("thread.message.updated", { role: "bot", blocks: blocks("missed") }),
        dm,
        bot,
        new Set(),
      ),
    ).toMatchObject({ kind: "missed-call", tag: "call:c1" });
    expect(
      pushMessageFor(
        event("thread.message.updated", { role: "bot", blocks: blocks("answered") }),
        dm,
        bot,
        new Set(),
      ),
    ).toBeNull();
  });

  it("stays quiet for the user's own messages, spoken call turns, edits and empty replies", () => {
    expect(
      pushMessageFor(
        event("thread.message.created", { role: "user", blocks: [] }),
        dm,
        bot,
        new Set(),
      ),
    ).toBeNull();
    expect(
      pushMessageFor(
        event("thread.message.created", { ...text("hi"), clientNonce: "call:x" }),
        dm,
        bot,
        new Set(),
      ),
    ).toBeNull();
    expect(
      pushMessageFor(event("thread.message.updated", text("edit")), dm, bot, new Set()),
    ).toBeNull();
    expect(
      pushMessageFor(
        event("thread.message.created", { role: "bot", blocks: [] }),
        dm,
        bot,
        new Set(),
      ),
    ).toBeNull();
    expect(pushMessageFor(event("run.waiting_input", {}), dm, bot, new Set())).toBeNull();
  });

  it("flags problems and takeovers", () => {
    expect(
      pushMessageFor(event("run.failed", { error: "Model quota hit" }), dm, bot, new Set()),
    ).toMatchObject({
      kind: "problem",
      body: "Model quota hit",
    });
    expect(
      pushMessageFor(
        event("computer.takeover.requested", { reason: "Log in to the bank" }),
        dm,
        bot,
        new Set(),
      ),
    ).toMatchObject({ kind: "takeover", requireInteraction: true });
  });

  it("clips long replies", () => {
    const message = pushMessageFor(
      event("thread.message.created", text("word ".repeat(100))),
      dm,
      bot,
      new Set(),
    );
    expect(message?.body.length).toBeLessThanOrEqual(180);
    expect(message?.body.endsWith("…")).toBe(true);
  });
});

describe("threadKey", () => {
  it("matches what the web app reports for the open chat", () => {
    expect(threadKey(dm)).toBe("bot:b1");
    expect(threadKey(group)).toBe("group:g1");
  });
});
