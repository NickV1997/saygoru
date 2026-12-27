import { describe, expect, it } from "vitest";
import {
  CallerVoiceGate,
  callerSaidWords,
  GATE_FRAME_MS,
  INTERRUPT_VOICED_MS,
} from "./caller-voice-gate";

/** Feeds `ms` of sound at one level. */
function feed(gate: CallerVoiceGate, rms: number, ms: number) {
  for (let t = 0; t < ms; t += GATE_FRAME_MS) gate.frame(rms);
}

/** A room, then one segment of sound shaped by `shape`. */
function segment(gate: CallerVoiceGate, shape: (gate: CallerVoiceGate) => void) {
  gate.start();
  shape(gate);
  return gate.end();
}

const ROOM = 0.004;
const CALLER = 0.12;

describe("CallerVoiceGate", () => {
  it("treats a short burst like a cough as noise, not a turn", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    expect(
      segment(gate, (g) => {
        feed(g, 0.3, 180);
        feed(g, ROOM, 300);
      }),
    ).toBe("noise");
  });

  it("accepts the caller's turn and learns their level", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    expect(segment(gate, (g) => feed(g, CALLER, 900))).toBe("caller");
    expect(gate.callerLevel).toBeCloseTo(CALLER);
  });

  it("cuts in only once the caller has held voice long enough", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    gate.start();
    feed(gate, CALLER, INTERRUPT_VOICED_MS - 2 * GATE_FRAME_MS);
    expect(gate.interrupting()).toBe(false);
    feed(gate, CALLER, 3 * GATE_FRAME_MS);
    expect(gate.interrupting()).toBe(true);
  });

  it("ignores a voice much quieter than the caller's, like someone on the street", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    segment(gate, (g) => feed(g, CALLER, 900));
    gate.start();
    feed(gate, 0.025, 1500);
    expect(gate.interrupting()).toBe(false);
    expect(gate.end()).toBe("far");
  });

  it("hears a caller who moved the phone away after a few tries", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    segment(gate, (g) => feed(g, CALLER, 900));
    const verdicts = Array.from({ length: 12 }, () => segment(gate, (g) => feed(g, 0.03, 900)));
    expect(verdicts).toContain("caller");
  });

  it("lets everything through when the mic cannot be metered", () => {
    const gate = new CallerVoiceGate();
    gate.start();
    feed(gate, 0, INTERRUPT_VOICED_MS);
    expect(gate.interrupting()).toBe(true);
    expect(gate.end()).toBe("caller");
  });
});

describe("callerSaidWords", () => {
  it("does not count sounds as words", () => {
    for (const text of [
      "",
      "[coughing]",
      "(cough) (cough)",
      "*sneezes*",
      "Ahem.",
      "Uh... hm",
      "Haha!",
    ]) {
      expect(callerSaidWords(text, false)).toBe(false);
    }
  });

  it("counts real words, even one", () => {
    expect(callerSaidWords("Wait", true)).toBe(true);
    expect(callerSaidWords("[coughs] sorry, go on", true)).toBe(true);
    expect(callerSaidWords("yeah", false)).toBe(true);
  });

  it("lets listener noises pass over a reply", () => {
    expect(callerSaidWords("Mm-hm.", true)).toBe(false);
    expect(callerSaidWords("yeah", true)).toBe(false);
  });
});

describe("CallerVoiceGate against street chatter", () => {
  it("never wears down until a stranger passes as the caller", () => {
    const gate = new CallerVoiceGate();
    feed(gate, ROOM, 1000);
    segment(gate, (g) => feed(g, CALLER, 900));
    const verdicts = Array.from({ length: 200 }, () => segment(gate, (g) => feed(g, 0.02, 900)));
    expect(verdicts).not.toContain("caller");
  });
});
