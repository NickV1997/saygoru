import { describe, expect, it } from "vitest";
import { isCallBargeIn, isInterimCallBargeIn } from "./barge-in.js";
import { createUtteranceStream } from "./speech-text.js";
import {
  CALL_ACKNOWLEDGEMENTS,
  CALL_ENDPOINT_DEFAULT_MS,
  CALL_ENDPOINT_MAX_MS,
  CALL_ENDPOINT_MIN_MS,
  callEndpointMs,
  isBackchannel,
  pickAcknowledgement,
} from "./turn-taking.js";

describe("callEndpointMs", () => {
  it.each([
    "so I was thinking about",
    "can you check my calendar and",
    "I need to, um",
    "the thing is,",
    "remind me to call the",
  ])("waits longer when the caller trails off: %s", (text) => {
    expect(callEndpointMs(text)).toBe(CALL_ENDPOINT_MAX_MS);
  });

  it.each(["yes", "no thanks.", "What's on my calendar today?", "Sounds good", "thank you"])(
    "replies quickly to a finished thought: %s",
    (text) => {
      expect(callEndpointMs(text)).toBeLessThanOrEqual(CALL_ENDPOINT_MIN_MS + 100);
    },
  );

  it("treats an unpunctuated question as finished once it has a few words", () => {
    expect(callEndpointMs("what time is my dentist appointment")).toBe(CALL_ENDPOINT_MIN_MS + 100);
  });

  it("uses the default for an ordinary statement", () => {
    expect(callEndpointMs("I moved the meeting to Thursday afternoon")).toBe(
      CALL_ENDPOINT_DEFAULT_MS,
    );
    expect(callEndpointMs("")).toBe(CALL_ENDPOINT_DEFAULT_MS);
  });
});

describe("backchannels", () => {
  it.each(["mm-hm", "Uh huh.", "yeah, yeah", "Oh okay", "got it", "makes sense"])(
    "%s is listening, not taking the turn",
    (text) => {
      expect(isBackchannel(text)).toBe(true);
      expect(isInterimCallBargeIn(text)).toBe(false);
      expect(isCallBargeIn(text)).toBe(false);
    },
  );

  it("still lets real interruptions through", () => {
    expect(isBackchannel("wait, that's the wrong day")).toBe(false);
    expect(isCallBargeIn("wait, that's the wrong day")).toBe(true);
    expect(isCallBargeIn("stop")).toBe(true);
  });
});

describe("acknowledgements", () => {
  it("never repeats the previous one", () => {
    for (const previous of CALL_ACKNOWLEDGEMENTS) {
      for (const roll of [0, 0.5, 0.999]) {
        expect(pickAcknowledgement(previous, () => roll)).not.toBe(previous);
      }
    }
  });
});

describe("first-clause streaming", () => {
  it("starts speaking at the first long-enough clause", () => {
    const stream = createUtteranceStream({ firstClause: true });
    expect(stream.update("Sure")).toEqual([]);
    expect(stream.update("Sure, I checked your calendar for tomorrow, and")).toEqual([
      "Sure, I checked your calendar for tomorrow,",
    ]);
    expect(stream.update("Sure, I checked your calendar for tomorrow, and it is clear. ")).toEqual([
      "and it is clear.",
    ]);
  });

  it("only splits the first utterance at a clause", () => {
    const stream = createUtteranceStream({ firstClause: true });
    stream.update("Okay, here is the first full sentence of the reply. Then, a second one");
    expect(
      stream.update(
        "Okay, here is the first full sentence of the reply. Then, a second one, still going",
      ),
    ).toEqual([]);
  });

  it("keeps sentence-only behaviour by default", () => {
    const stream = createUtteranceStream();
    expect(stream.update("Sure, I checked your calendar for tomorrow, and")).toEqual([]);
  });
});
