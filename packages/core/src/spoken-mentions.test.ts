import { describe, expect, it } from "vitest";
import { addSpokenMentions } from "./spoken-mentions.js";

const team = [
  { id: "sec", name: "Cyber Security" },
  { id: "eng", name: "Software Engineer" },
  { id: "fin", name: "Financial Coach" },
  { id: "max", name: "Max" },
];

describe("addSpokenMentions", () => {
  it("tags everyone when the user talks to the room", () => {
    const result = addSpokenMentions(
      "how is everyone and what did you guys work on yesterday",
      team,
    );
    expect(result.text).toBe("how is @everyone and what did you guys work on yesterday");
    expect(result.everyone).toBe(true);
    expect(result.botIds).toEqual(["sec", "eng", "fin", "max"]);
  });

  it("puts the tag in front for other ways of addressing the room", () => {
    expect(addSpokenMentions("morning guys, any blockers?", team).text).toBe(
      "@everyone morning guys, any blockers?",
    );
  });

  it("tags an agent by name, even misheard", () => {
    const result = addSpokenMentions(
      "i wanna hear what cuber security has to say about this",
      team,
    );
    expect(result.text).toBe("i wanna hear what @Cyber Security has to say about this");
    expect(result.botIds).toEqual(["sec"]);
    expect(result.everyone).toBe(false);
  });

  it("finds a name run together or split differently", () => {
    expect(addSpokenMentions("cybersecurity, is this safe?", team).text).toBe(
      "@Cyber Security, is this safe?",
    );
  });

  it("tags several agents in the order they were named", () => {
    const result = addSpokenMentions(
      "software engineer and financial coach, can you two sync up",
      team,
    );
    expect(result.text).toBe("@Software Engineer and @Financial Coach, can you two sync up");
    expect(result.botIds).toEqual(["eng", "fin"]);
  });

  it("matches short names exactly only", () => {
    expect(addSpokenMentions("max, what's next", team).botIds).toEqual(["max"]);
    expect(addSpokenMentions("the mix is wrong", team).botIds).toEqual([]);
  });

  it("does not tag ordinary words that look nothing like a name", () => {
    const result = addSpokenMentions("let's talk about security in general", team);
    expect(result.text).toBe("let's talk about security in general");
    expect(result.botIds).toEqual([]);
  });

  it("falls back to everyone or to the last speaker", () => {
    expect(addSpokenMentions("let's get started", team, "everyone").text).toBe(
      "@everyone let's get started",
    );
    const followUp = addSpokenMentions("tell me more", team, "fin");
    expect(followUp.text).toBe("tell me more");
    expect(followUp.botIds).toEqual(["fin"]);
  });

  it("keeps tags the user already wrote", () => {
    expect(addSpokenMentions("@Max what's up", team).text).toBe("@Max what's up");
  });
});
