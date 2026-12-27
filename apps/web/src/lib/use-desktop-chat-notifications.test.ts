import { describe, expect, it } from "vitest";
import {
  chatSnapshot,
  type NotifiableChat,
  newlyUnreadChats,
} from "./use-desktop-chat-notifications";

const chat = (key: string, unread: boolean, preview = "hi"): NotifiableChat => ({
  key,
  name: key,
  preview,
  unread,
  spaceId: "s",
  path: `/app/${key}`,
});

describe("newlyUnreadChats", () => {
  it("records on first look instead of replaying old unread chats", () => {
    expect(newlyUnreadChats(null, [chat("b:1", true)], undefined)).toEqual([]);
  });

  it("announces a chat that became unread, and again for its next message", () => {
    const before = chatSnapshot([chat("b:1", false), chat("b:2", false)]);
    const now = [chat("b:1", true, "Done"), chat("b:2", false)];
    expect(newlyUnreadChats(before, now, undefined).map((c) => c.key)).toEqual(["b:1"]);
    expect(newlyUnreadChats(chatSnapshot(now), now, undefined)).toEqual([]);
    const next = [chat("b:1", true, "One more thing"), chat("b:2", false)];
    expect(newlyUnreadChats(chatSnapshot(now), next, undefined).map((c) => c.key)).toEqual(["b:1"]);
  });

  it("leaves the open chat and brand-new chats alone", () => {
    const before = chatSnapshot([chat("b:1", false)]);
    expect(newlyUnreadChats(before, [chat("b:1", true), chat("b:new", true)], "b:1")).toEqual([]);
  });
});
