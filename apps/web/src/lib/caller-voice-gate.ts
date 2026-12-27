/**
 * Decides whether sound on the caller's microphone is the caller talking to the bot, or
 * a cough, a bump, a passing siren or someone else nearby. Voice activity detectors hear
 * all of those as "speech"; a person on the phone does not stop for them.
 *
 * Two signals, both from loudness alone so they work with any provider:
 * - Duration: a cough or a clap is a burst of a couple hundred milliseconds; a turn, even
 *   "wait", holds voice for longer.
 * - Nearness: the caller speaks into the phone, so their voice arrives far louder than a
 *   stranger a few metres away. The gate learns the caller's own level from the turns it
 *   accepts and ignores sound well below it.
 *
 * It fails open: with no usable level (a suspended audio context, a browser that cannot
 * meter the mic) every segment counts as the caller, which is how calls behaved before.
 */

import { isBackchannel } from "@saygoru/core";

/** How often the mic level is sampled. */
export const GATE_FRAME_MS = 30;
/** Voice held this long over a reply is the caller cutting in, not a cough. */
export const INTERRUPT_VOICED_MS = 400;
/** A whole segment with less voice than this was a cough, a bump or a click. */
export const TURN_VOICED_MS = 250;
/** Sound under this share of the caller's own level is someone else, further away. */
const NEAR_RATIO = 0.35;
/** Each rejected far voice lowers the learned level a little, so a caller who moved the
 * phone away is heard again after a few tries rather than ignored for the rest of the call. */
const FAR_DECAY = 0.9;
/** The learned level never decays below this share of the loudest the caller has been,
 * so a run of nearby chatter cannot wear the gate down until strangers get through. */
const VOICE_KEEP = 0.6;
/** "Near now" looks back this many frames (~300 ms), so a word's gaps do not flicker. */
const RECENT_FRAMES = 10;
const MIN_THRESHOLD = 0.006;
const FLOOR_START = 0.01;

export type GateVerdict = "caller" | "noise" | "far";

export class CallerVoiceGate {
  /** Ambient level between segments. */
  private floor = FLOOR_START;
  /** The caller's own speaking level, learned from accepted turns; null until the first. */
  private voice: number | null = null;
  private loudest = 0;
  private frames: number[] | null = null;
  private heardSignal = false;

  /** Feeds one mic level reading (RMS, 0 to 1). */
  frame(rms: number): void {
    if (rms > 0) this.heardSignal = true;
    if (this.frames) {
      this.frames.push(rms);
      return;
    }
    // Between segments the mic hears the room: track it slowly, ignoring loud moments.
    if (rms < this.floor * 3) this.floor = Math.max(0.002, this.floor * 0.95 + rms * 0.05);
  }

  /** Sound started (the provider's voice detector or our own). */
  start(): void {
    this.frames = [];
    this.heardSignal = false;
  }

  get open(): boolean {
    return this.frames !== null;
  }

  /** False when the mic gives no levels: the gate then lets everything through. */
  get available(): boolean {
    return this.heardSignal;
  }

  /** Learned caller level, for tests and diagnostics. */
  get callerLevel(): number | null {
    return this.voice;
  }

  private threshold(): number {
    return Math.max(MIN_THRESHOLD, this.floor * 2.5, this.voice ? this.voice * NEAR_RATIO : 0);
  }

  /** Whether the last few readings were near, caller-loud sound. */
  nearNow(): boolean {
    if (!this.frames) return false;
    if (!this.heardSignal) return true;
    const threshold = this.threshold();
    return this.frames.slice(-RECENT_FRAMES).some((rms) => rms >= threshold);
  }

  /** Milliseconds of near, caller-loud voice in the open segment. */
  voicedMs(): number {
    if (!this.frames) return 0;
    const threshold = this.threshold();
    return this.frames.filter((rms) => rms >= threshold).length * GATE_FRAME_MS;
  }

  /** Whether the open segment has become the caller cutting in over the bot. */
  interrupting(): boolean {
    if (!this.frames) return false;
    // No levels yet is not proof of anything; with none at all, behave as before.
    if (!this.available) return this.frames.length * GATE_FRAME_MS >= INTERRUPT_VOICED_MS;
    return this.voicedMs() >= INTERRUPT_VOICED_MS;
  }

  /** Closes the segment and judges it. Accepted turns teach the gate the caller's level. */
  end(): GateVerdict {
    const frames = this.frames ?? [];
    this.frames = null;
    if (!this.heardSignal) return "caller";
    const threshold = this.threshold();
    const voiced = frames.filter((rms) => rms >= threshold);
    if (voiced.length * GATE_FRAME_MS >= TURN_VOICED_MS) {
      const sorted = [...voiced].sort((a, b) => a - b);
      const level = sorted[Math.floor(sorted.length / 2)] ?? threshold;
      this.voice = this.voice === null ? level : this.voice * 0.7 + level * 0.3;
      this.loudest = Math.max(this.loudest, this.voice);
      return "caller";
    }
    // Plenty of sound, just not loud enough to be the caller: a voice further away.
    const floorOnly = Math.max(MIN_THRESHOLD, this.floor * 2.5);
    const audible = frames.filter((rms) => rms >= floorOnly).length * GATE_FRAME_MS;
    if (this.voice !== null && audible >= TURN_VOICED_MS) {
      this.voice = Math.max(this.loudest * VOICE_KEEP, this.voice * FAR_DECAY);
      return "far";
    }
    return "noise";
  }
}

/** Transcriber labels for sounds, not speech: "[coughing]", "(laughs)", "*sneezes*". */
const SOUND_TAG = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g;
/** Sounds a transcriber spells out that are not words to the bot. */
const NOT_WORDS = new Set([
  "cough",
  "coughs",
  "coughing",
  "ahem",
  "achoo",
  "sneeze",
  "sniff",
  "um",
  "uh",
  "er",
  "erm",
  "ah",
  "oh",
  "eh",
  "hm",
  "hmm",
  "mm",
  "mmm",
  "huh",
  "ha",
  "haha",
  "hahaha",
  "ugh",
  "argh",
  "whoa",
  "ow",
  "ouch",
]);

/**
 * Whether a transcript holds words meant for the bot. Over a reply, listener noises
 * ("mm-hm", "yeah") do not count either: they mean "go on".
 */
export function callerSaidWords(text: string, overReply: boolean): boolean {
  const cleaned = text.replace(SOUND_TAG, " ");
  const words = cleaned
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word && !NOT_WORDS.has(word.replace(/'/g, "")));
  if (!words.some((word) => /\p{L}{2,}|\p{N}/u.test(word))) return false;
  if (overReply && isBackchannel(cleaned)) return false;
  return true;
}

/**
 * Samples the microphone's loudness into a gate. Returns a stop function; it never throws,
 * since a call without the gate still works.
 */
export function meterMicrophone(stream: MediaStream, gate: CallerVoiceGate): () => void {
  const Context =
    typeof AudioContext !== "undefined"
      ? AudioContext
      : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return () => undefined;
  let context: AudioContext;
  try {
    context = new Context();
  } catch {
    return () => undefined;
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    void context.resume().catch(() => undefined);
    timer = setInterval(() => {
      if (context.state !== "running") {
        gate.frame(0);
        return;
      }
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      gate.frame(Math.sqrt(sum / samples.length));
    }, GATE_FRAME_MS);
  } catch {
    // Metering unsupported: the gate stays unavailable and lets everything through.
  }
  return () => {
    if (timer) clearInterval(timer);
    void context.close().catch(() => undefined);
  };
}
