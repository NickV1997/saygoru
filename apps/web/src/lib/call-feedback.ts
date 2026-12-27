import { CALL_ACKNOWLEDGEMENTS, pickAcknowledgement } from "@saygoru/core";
import keyboardUrl from "./call-audio/cherry-red-typing.mp3?url";
import { Speaker } from "./tts.js";

/**
 * How long a turn may go quiet before the bot acknowledges it. People answer quick
 * questions without filler; they only say "one sec" when the answer is actually slow.
 */
export const ACKNOWLEDGE_AFTER_MS = 1_400;

/** Quiet enough to sit under the conversation, as keys heard down a phone line. */
const TYPING_VOLUME = 0.32;
/** Fades keep the typing from clicking in and out when a voice starts or stops. */
const TYPING_FADE_IN_S = 0.25;
const TYPING_FADE_OUT_S = 0.15;
/** Work shorter than this stays silent. */
export const TYPING_DELAY_MS = 600;

/** Local call audio. The acknowledgement has its own player so it can never cancel a reply. */
export function createCallFeedback(botId: string, onSpoken: (text: string) => void) {
  const voice = new Speaker();
  voice.unlock();
  // Rendered now so an acknowledgement lands the instant a turn turns out slow.
  voice.prefetch(CALL_ACKNOWLEDGEMENTS, { botId });
  let lastAck: string | undefined;
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    void context.resume().catch(() => undefined);
  } catch {
    /* Calls still work on devices without Web Audio. */
  }
  let recording: AudioBuffer | undefined;
  /** The loop now playing, with its own fade so a fading tail never mutes the next one. */
  let playback: { source: AudioBufferSourceNode; fade: GainNode } | undefined;
  let position = 0;
  let started = 0;
  const loading = new AbortController();
  if (context) {
    const audio = context;
    void fetch(keyboardUrl, { signal: loading.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const decoded = await audio.decodeAudioData(await response.arrayBuffer());
        if (loading.signal.aborted) return;
        recording = decoded;
        sync();
      })
      .catch(() => undefined);
  }
  let thinking: ReturnType<typeof setTimeout> | undefined;
  let update: ReturnType<typeof setTimeout> | undefined;
  let pending = "";
  let progressRun = "";
  let lastUpdate = 0;
  const announced = new Set<string>();
  /** Work is under way, and has been for long enough to be worth hearing. */
  let working = false;
  let workDelay: ReturnType<typeof setTimeout> | undefined;
  let ducked = false;
  let closed = false;

  function sync() {
    if (!context || !recording) return;
    const audible = working && !ducked && !closed && voice.state.status !== "speaking";
    const now = context.currentTime;
    if (!audible) {
      if (!playback) return;
      const { source, fade } = playback;
      playback = undefined;
      position = (position + now - started) % recording.duration;
      fade.gain.cancelScheduledValues(now);
      fade.gain.setValueAtTime(fade.gain.value, now);
      fade.gain.linearRampToValueAtTime(0, now + TYPING_FADE_OUT_S);
      source.stop(now + TYPING_FADE_OUT_S);
      source.onended = () => {
        source.disconnect();
        fade.disconnect();
      };
      return;
    }
    if (playback) return;
    const fade = context.createGain();
    fade.gain.setValueAtTime(0, now);
    fade.gain.linearRampToValueAtTime(TYPING_VOLUME, now + TYPING_FADE_IN_S);
    fade.connect(context.destination);
    const source = context.createBufferSource();
    source.buffer = recording;
    source.loop = true;
    source.connect(fade);
    started = now;
    source.start(now, position);
    playback = { source, fade };
  }
  const unsubscribe = voice.subscribe((state) => {
    if (state.status === "speaking" && state.caption) onSpoken(state.caption);
    sync();
  });
  function say(text: string) {
    // Prefetched phrases play at once; anything else streams like a reply.
    if ((CALL_ACKNOWLEDGEMENTS as readonly string[]).includes(text)) {
      void voice.speak(text, { botId });
      return;
    }
    const stream = voice.stream({ botId });
    stream.push(text);
    stream.end();
  }
  function clearUpdate() {
    clearTimeout(update);
    update = undefined;
    pending = "";
  }
  function cancelThinking() {
    clearUpdate();
    clearTimeout(thinking);
    thinking = undefined;
    voice.stop();
  }
  return {
    /**
     * Arms an acknowledgement for the turn just sent: spoken only if the reply has not
     * started within ACKNOWLEDGE_AFTER_MS, and never the same phrase twice in a row.
     * Returns the phrase so the caller can keep it out of the echo filter's way.
     */
    think(): string {
      cancelThinking();
      const ack = pickAcknowledgement(lastAck);
      thinking = setTimeout(() => {
        thinking = undefined;
        if (closed || ducked) return;
        lastAck = ack;
        say(ack);
      }, ACKNOWLEDGE_AFTER_MS);
      return ack;
    },
    progress(runId: string, text: string) {
      if (closed || ducked || !text) return;
      if (progressRun !== runId) {
        clearUpdate();
        announced.clear();
        progressRun = runId;
        // Leave room for the spoken handoff before the first progress note.
        lastUpdate = Date.now() - 8500;
      }
      if (announced.has(text)) return;
      pending = text;
      if (update !== undefined) return;
      update = setTimeout(
        () => {
          const latest = pending;
          clearUpdate();
          if (closed || ducked || voice.isSpeaking()) return;
          announced.add(latest);
          lastUpdate = Date.now();
          say(latest);
        },
        Math.max(350, lastUpdate + 12000 - Date.now()),
      );
    },
    cancelThinking,
    /** Loudness of an acknowledgement or progress line being spoken right now. */
    level: () => voice.level(),
    /**
     * Typing plays for as long as the agent is on the turn, from the handoff until the
     * answer starts, pausing only while someone speaks. It starts after TYPING_DELAY_MS so
     * an answer that comes back at once is not preceded by a blip of keys.
     */
    work(active: boolean) {
      if (!active) {
        clearTimeout(workDelay);
        workDelay = undefined;
        working = false;
        sync();
        return;
      }
      if (working || workDelay !== undefined) return;
      workDelay = setTimeout(() => {
        workDelay = undefined;
        working = true;
        sync();
      }, TYPING_DELAY_MS);
    },
    duck(active: boolean) {
      ducked = active;
      if (active) cancelThinking();
      sync();
    },
    close() {
      closed = true;
      clearTimeout(workDelay);
      loading.abort();
      unsubscribe();
      cancelThinking();
      voice.clearPrefetched();
      sync();
      void context?.close().catch(() => undefined);
    },
  };
}
