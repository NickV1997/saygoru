import {
  CallerVoiceGate,
  callerSaidWords,
  type GateVerdict,
  meterMicrophone,
} from "./caller-voice-gate.js";
import { withSpaceHeaders } from "./rpc.js";

/** A live voice call carried over WebRTC; the server joins it to the bot. */
export interface RealtimeVoiceLink {
  setMuted(muted: boolean): void;
  close(): void;
}

/** Above this the far end is talking. */
const SPEAKING_LEVEL = 0.02;
const LEVEL_POLL_MS = 120;
/** A pause inside a reply this short still reads as the bot speaking. */
const SPEAKING_HOLD_MS = 600;
/** How long a near sound waits on its transcript before it is let through anyway. */
const TRANSCRIPT_TIMEOUT_MS = 4_000;
/** The agent's answer is in: the voice should start saying it within this. */
const ANSWER_START_MS = 4_000;
/** The server gives the agent three minutes; past this, no answer is coming. */
const HANDOFF_TIMEOUT_MS = 200_000;
const ASK_AGENT = "ask_agent";
const ACTIVE_RESPONSE_ERROR = "conversation_already_has_active_response";

/**
 * Opens a live voice call for the bot, or resolves null when this browser or the voice
 * provider cannot hold one, so the caller falls back to turn-by-turn speech.
 */
export async function connectRealtimeVoice(opts: {
  botId: string;
  callId: string;
  spaceId: string | null;
  signal: AbortSignal;
  /** Plays the bot's voice; it must already be allowed to make sound. */
  play: (stream: MediaStream) => void;
  onCallerSpeaking: (speaking: boolean) => void;
  onSpeaking: (speaking: boolean) => void;
  /** The voice handed a request to the agent and is waiting on its answer. */
  onWorking?: (working: boolean) => void;
  /** The voice decided to hang up; its goodbye follows, then the call should end. */
  onHangUp?: () => void;
  /** Lower the bot's voice while it is unclear whether the caller is cutting in. */
  duck?: (ducked: boolean) => void;
  onClosed: () => void;
}): Promise<RealtimeVoiceLink | null> {
  if (typeof RTCPeerConnection === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return null;
  }
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const pc = new RTCPeerConnection();
  let closed = false;
  let poll: ReturnType<typeof setInterval> | null = null;
  let watch: ReturnType<typeof setInterval> | null = null;
  const gate = new CallerVoiceGate();
  const stopMeter = meterMicrophone(mic, gate);
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(answering);
    clearTimeout(handoffTimer);
    if (poll) clearInterval(poll);
    if (watch) clearInterval(watch);
    stopMeter();
    for (const track of mic.getTracks()) track.stop();
    pc.close();
  };
  opts.signal.addEventListener("abort", close, { once: true });

  let events: RTCDataChannel | null = null;
  const send = (event: Record<string, unknown>) => {
    if (events?.readyState === "open") events.send(JSON.stringify(event));
  };
  /** This device decides turns (the session update took effect). */
  let gating = false;
  /** OpenAI's own account of its audio: started and stopped playing to the caller. */
  let voicePlaying = false;
  let voiceStartedAt = 0;
  let responseActive = false;
  let replyItem: string | null = null;
  let verdict: GateVerdict | null = null;
  let cutIn = false;
  let ducked = false;
  let speakingNow = false;
  let lastLoud = 0;
  let callerNear = false;
  /** ask_agent calls the agent has not answered yet. */
  const handoffs = new Set<string>();
  let handoffTimer: ReturnType<typeof setTimeout> | undefined;
  /** The agent answered; the voice has not started saying it yet. */
  let answering: ReturnType<typeof setTimeout> | undefined;
  /** response.create sent from here and not yet created: those are the caller's turns. */
  let requested = 0;
  /** A caller's turn refused because the voice was mid-response: asked again when it ends. */
  let retryTurn = false;
  let workingNow = false;
  /**
   * Near sounds waiting on their transcript. Only words decide: noise (a cough fit, a
   * siren, a laugh) never stops the reply or gets an answer, however long it lasts.
   */
  const pending = new Map<
    string,
    { overReply: boolean; text: string; timer: ReturnType<typeof setTimeout> }
  >();

  const duck = (on: boolean) => {
    if (ducked === on) return;
    ducked = on;
    opts.duck?.(on);
  };
  const report = () => {
    const next = voicePlaying || Date.now() - lastLoud < SPEAKING_HOLD_MS;
    if (next === speakingNow) return;
    speakingNow = next;
    opts.onSpeaking(next);
  };
  const reportWorking = () => {
    const next = !closed && (handoffs.size > 0 || answering !== undefined);
    if (next === workingNow) return;
    workingNow = next;
    opts.onWorking?.(next);
  };
  const handOff = (callId: string | undefined) => {
    if (!callId || handoffs.has(callId)) return;
    handoffs.add(callId);
    clearTimeout(handoffTimer);
    handoffTimer = setTimeout(() => {
      handoffs.clear();
      reportWorking();
    }, HANDOFF_TIMEOUT_MS);
    reportWorking();
  };
  /** The agent's answer reached the voice: typing runs on until the voice starts saying it. */
  const answered = (callId: string | undefined) => {
    if (!callId || !handoffs.delete(callId)) return;
    if (!handoffs.size) clearTimeout(handoffTimer);
    clearTimeout(answering);
    answering = setTimeout(() => {
      answering = undefined;
      reportWorking();
    }, ANSWER_START_MS);
    reportWorking();
  };
  const answerStarted = () => {
    if (answering === undefined) return;
    clearTimeout(answering);
    answering = undefined;
    reportWorking();
  };
  const requestResponse = () => {
    requested += 1;
    send({ type: "response.create" });
  };
  /** The caller really is cutting in: stop the reply where they heard it end. */
  const cutReply = () => {
    if (cutIn) return;
    cutIn = true;
    duck(false);
    if (responseActive) send({ type: "response.cancel" });
    if (voicePlaying) {
      send({ type: "output_audio_buffer.clear" });
      if (replyItem) {
        send({
          type: "conversation.item.truncate",
          item_id: replyItem,
          content_index: 0,
          audio_end_ms: Math.max(0, Date.now() - voiceStartedAt),
        });
      }
    }
    voicePlaying = false;
    lastLoud = 0;
    report();
  };
  /** Keeps a sound out of what the voice answers and out of the chat. */
  const discard = (itemId: string) => {
    send({ type: "conversation.item.delete", item_id: itemId });
  };
  const decide = (itemId: string, words: boolean) => {
    const entry = pending.get(itemId);
    if (!entry) return;
    pending.delete(itemId);
    clearTimeout(entry.timer);
    if (!words) {
      discard(itemId);
      if (!pending.size && !gate.open) duck(false);
      return;
    }
    if (speakingNow) cutReply();
    duck(false);
    requestResponse();
  };
  const hear = (itemId: string | undefined, text: string, final: boolean) => {
    if (!itemId) return;
    const entry = pending.get(itemId);
    if (!entry) return;
    entry.text = final ? text : entry.text + text;
    if (callerSaidWords(entry.text, entry.overReply)) decide(itemId, true);
    else if (final) decide(itemId, false);
  };

  const handle = (event: ServerEvent) => {
    switch (event.type) {
      case "session.updated":
        gating = event.session?.audio?.input?.turn_detection?.create_response === false;
        return;
      case "input_audio_buffer.speech_started":
        gate.start();
        cutIn = false;
        verdict = null;
        return;
      case "input_audio_buffer.speech_stopped":
        opts.onCallerSpeaking(false);
        verdict = gate.end();
        return;
      case "input_audio_buffer.committed": {
        if (!gating || !event.item_id) return;
        const judged = verdict ?? "caller";
        verdict = null;
        // Too quiet to be the caller (someone nearby) or too short to be words: never
        // stops or answers, even if the transcriber makes words out of it.
        if (judged !== "caller") {
          discard(event.item_id);
          if (!pending.size) duck(false);
          return;
        }
        const itemId = event.item_id;
        pending.set(itemId, {
          overReply: speakingNow,
          text: "",
          // A transcript that never comes: let the turn through, as calls did before.
          timer: setTimeout(() => decide(itemId, true), TRANSCRIPT_TIMEOUT_MS),
        });
        return;
      }
      case "conversation.item.input_audio_transcription.delta":
        hear(event.item_id, event.delta ?? "", false);
        return;
      case "conversation.item.input_audio_transcription.completed":
        hear(event.item_id, event.transcript ?? "", true);
        return;
      case "conversation.item.input_audio_transcription.failed":
        if (event.item_id) decide(event.item_id, true);
        return;
      case "response.created":
        responseActive = true;
        cutIn = false;
        // Not one this device asked for: the server answering a tool call. A backstop for
        // when the tool result's own item event does not reach this channel.
        if (requested > 0) requested -= 1;
        else if (gating) answered(handoffs.values().next().value);
        return;
      case "conversation.item.added":
      case "conversation.item.created":
      case "conversation.item.done":
        if (event.item?.type === "function_call_output") answered(event.item.call_id);
        return;
      case "response.done":
        responseActive = false;
        if (retryTurn) {
          retryTurn = false;
          requestResponse();
        }
        return;
      case "error":
        // The server was mid-update when the caller's turn came in: answer it right after.
        if (event.error?.code === ACTIVE_RESPONSE_ERROR && requested > 0) {
          requested -= 1;
          retryTurn = true;
        }
        return;
      case "response.output_item.added":
        if (event.item?.type === "message") replyItem = event.item.id ?? null;
        return;
      case "output_audio_buffer.started":
        answerStarted();
        voicePlaying = true;
        voiceStartedAt = Date.now();
        report();
        return;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        voicePlaying = false;
        report();
        return;
      case "response.output_item.done":
        if (event.item?.type === "function_call" && event.item.name === "end_call") {
          opts.onHangUp?.();
        }
        if (event.item?.type === "function_call" && event.item.name === ASK_AGENT) {
          handOff(event.item.call_id);
        }
        return;
      case "response.function_call_arguments.done":
        if (event.name === "end_call") opts.onHangUp?.();
        if (event.name === ASK_AGENT) handOff(event.call_id);
        return;
    }
  };

  try {
    for (const track of mic.getTracks()) pc.addTrack(track, mic);
    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      opts.play(stream);
    };
    pc.onconnectionstatechange = () => {
      if (closed) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        close();
        opts.onClosed();
      }
    };
    events = pc.createDataChannel("oai-events");
    events.onopen = () => {
      // Turn decisions move to this device: OpenAI's detector hears a cough or a stranger
      // as speech and cut the reply for it. Until this lands the old behavior stands.
      send({
        type: "session.update",
        session: {
          type: "realtime",
          audio: {
            input: {
              turn_detection: {
                type: "semantic_vad",
                eagerness: "auto",
                create_response: false,
                interrupt_response: false,
              },
            },
          },
        },
      });
    };
    events.onmessage = ({ data }) => {
      if (closed || typeof data !== "string") return;
      try {
        handle(JSON.parse(data) as ServerEvent);
      } catch {
        // Ignore non-event data.
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch("/api/voice/realtime", {
      method: "POST",
      headers: withSpaceHeaders({ "content-type": "application/json" }, opts.spaceId),
      credentials: "include",
      body: JSON.stringify({ botId: opts.botId, callId: opts.callId, sdp: offer.sdp }),
      signal: opts.signal,
    });
    if (!res.ok) {
      close();
      return null;
    }
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  } catch (error) {
    close();
    if (opts.signal.aborted) return null;
    throw error;
  }

  // Who is talking: OpenAI's audio events when they arrive, and the incoming audio level
  // as well, since not every browser reports one or the other.
  poll = setInterval(() => {
    const receiver = pc.getReceivers().find((r) => r.track.kind === "audio");
    const level = receiver?.getSynchronizationSources?.()[0]?.audioLevel ?? 0;
    if (level > SPEAKING_LEVEL && !cutIn) lastLoud = Date.now();
    report();
  }, LEVEL_POLL_MS);
  // While sound is near the mic the reply dips, as a person trails off when someone makes
  // a noise; it comes back up as soon as the sound stops or turns out not to be words.
  watch = setInterval(() => {
    const near = gate.open && gate.nearNow();
    if (near !== callerNear) {
      callerNear = near;
      opts.onCallerSpeaking(near);
    }
    if (!gating) return;
    duck(speakingNow && (near || pending.size > 0));
  }, 50);

  return {
    setMuted: (muted) => {
      for (const track of mic.getAudioTracks()) track.enabled = !muted;
    },
    close,
  };
}

interface ServerEvent {
  type?: string;
  name?: string;
  item_id?: string;
  call_id?: string;
  delta?: string;
  transcript?: string;
  item?: { id?: string; type?: string; name?: string; call_id?: string };
  error?: { code?: string };
  session?: { audio?: { input?: { turn_detection?: { create_response?: boolean } | null } } };
}
