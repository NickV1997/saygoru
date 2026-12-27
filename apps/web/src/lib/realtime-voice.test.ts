import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallerVoiceGate } from "./caller-voice-gate";
import { GATE_FRAME_MS } from "./caller-voice-gate";

const meter = vi.hoisted(() => ({ gate: null as CallerVoiceGate | null }));
vi.mock("./caller-voice-gate.js", async (load) => {
  const actual = await load<typeof import("./caller-voice-gate")>();
  return {
    ...actual,
    meterMicrophone: (_stream: MediaStream, gate: CallerVoiceGate) => {
      meter.gate = gate;
      return () => undefined;
    },
  };
});

import { connectRealtimeVoice } from "./realtime-voice";

class FakeChannel {
  readyState = "open";
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  types() {
    return this.sent.map((event) => event.type);
  }
}

let channel: FakeChannel;

class FakePeer {
  connectionState = "connected";
  ontrack = null;
  onconnectionstatechange = null;
  addTrack() {}
  createDataChannel() {
    channel = new FakeChannel();
    return channel;
  }
  async createOffer() {
    return { type: "offer", sdp: "offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  getReceivers() {
    return [];
  }
  close() {}
}

function feed(rms: number, ms: number) {
  for (let t = 0; t < ms; t += GATE_FRAME_MS) meter.gate!.frame(rms);
}

async function connect() {
  const events = {
    onCallerSpeaking: vi.fn(),
    onSpeaking: vi.fn(),
    onHangUp: vi.fn(),
    onWorking: vi.fn(),
    duck: vi.fn(),
    onClosed: vi.fn(),
  };
  const link = await connectRealtimeVoice({
    botId: "bot",
    callId: "call",
    spaceId: null,
    signal: new AbortController().signal,
    play: vi.fn(),
    ...events,
  });
  channel.onopen?.();
  channel.emit({
    type: "session.updated",
    session: { audio: { input: { turn_detection: { create_response: false } } } },
  });
  feed(0.004, 600);
  return { link, ...events };
}

/** The bot is mid-reply and audible. */
function botTalking() {
  channel.emit({ type: "response.created" });
  channel.emit({ type: "response.output_item.added", item: { id: "reply_1", type: "message" } });
  channel.emit({ type: "output_audio_buffer.started" });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("RTCPeerConnection", FakePeer);
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("answer", { status: 200 })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("connectRealtimeVoice", () => {
  it("takes turn decisions onto the device", async () => {
    await connect();
    expect(channel.sent[0]).toMatchObject({
      type: "session.update",
      session: {
        audio: { input: { turn_detection: { create_response: false, interrupt_response: false } } },
      },
    });
  });

  it("is working from the agent handoff until the voice starts the answer", async () => {
    const { onWorking } = await connect();
    channel.emit({
      type: "response.function_call_arguments.done",
      name: "ask_agent",
      call_id: "call_1",
    });
    expect(onWorking).toHaveBeenLastCalledWith(true);
    // The answer is in, but silence until the voice speaks it still counts as working.
    channel.emit({
      type: "conversation.item.added",
      item: { type: "function_call_output", call_id: "call_1" },
    });
    channel.emit({ type: "response.created" });
    expect(onWorking).toHaveBeenCalledTimes(1);
    channel.emit({ type: "output_audio_buffer.started" });
    expect(onWorking).toHaveBeenLastCalledWith(false);
  });

  it("treats a response it did not ask for as the agent's answer", async () => {
    const { onWorking } = await connect();
    channel.emit({
      type: "response.output_item.done",
      item: { type: "function_call", name: "ask_agent", call_id: "call_1" },
    });
    expect(onWorking).toHaveBeenLastCalledWith(true);
    channel.emit({ type: "response.created" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onWorking).toHaveBeenLastCalledWith(false);
  });

  it("keeps working while the caller chats over the agent's work", async () => {
    const { onWorking } = await connect();
    channel.emit({
      type: "response.function_call_arguments.done",
      name: "ask_agent",
      call_id: "call_1",
    });
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.2, 800);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "chat" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "chat",
      transcript: "how long will it take",
    });
    expect(channel.types()).toContain("response.create");
    channel.emit({ type: "response.created" });
    expect(onWorking).toHaveBeenLastCalledWith(true);
  });

  it("answers the caller's turn once a progress update it collided with ends", async () => {
    await connect();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.2, 800);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "turn" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "turn",
      transcript: "what time is it there",
    });
    const asked = () => channel.types().filter((type) => type === "response.create").length;
    expect(asked()).toBe(1);
    channel.emit({
      type: "error",
      error: { code: "conversation_already_has_active_response" },
    });
    channel.emit({ type: "response.done" });
    expect(asked()).toBe(2);
  });

  it("shows the bot speaking from OpenAI's own audio events", async () => {
    const { onSpeaking } = await connect();
    botTalking();
    expect(onSpeaking).toHaveBeenLastCalledWith(true);
    channel.emit({ type: "output_audio_buffer.stopped" });
    await vi.advanceTimersByTimeAsync(200);
    expect(onSpeaking).toHaveBeenLastCalledWith(false);
  });

  it("dips the reply for a long coughing fit, and never stops or answers it", async () => {
    const { duck } = await connect();
    botTalking();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.3, 20_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(duck).toHaveBeenLastCalledWith(true);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "cough" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "cough",
      transcript: "[coughing]",
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(duck).toHaveBeenLastCalledWith(false);
    expect(channel.types()).not.toContain("response.cancel");
    expect(channel.types()).not.toContain("output_audio_buffer.clear");
    expect(channel.types()).not.toContain("response.create");
    expect(channel.sent).toContainEqual({ type: "conversation.item.delete", item_id: "cough" });
  });

  it("stops the reply once the caller's words come through, then answers them", async () => {
    await connect();
    botTalking();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.12, 900);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "turn" });
    expect(channel.types()).not.toContain("response.cancel");

    channel.emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "turn",
      delta: "Wait, ",
    });
    expect(channel.types()).toEqual(
      expect.arrayContaining(["response.cancel", "output_audio_buffer.clear"]),
    );
    expect(channel.sent).toContainEqual(
      expect.objectContaining({ type: "conversation.item.truncate", item_id: "reply_1" }),
    );
    expect(channel.types().at(-1)).toBe("response.create");
  });

  it("never stops or answers for a voice much quieter than the caller's", async () => {
    const { duck } = await connect();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.12, 900);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "mine" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "mine",
      transcript: "Tell me about my day.",
    });
    channel.sent = [];
    duck.mockClear();

    botTalking();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.02, 2000);
    await vi.advanceTimersByTimeAsync(100);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "stranger" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "stranger",
      transcript: "Excuse me, is this the bus to Union?",
    });

    expect(duck).not.toHaveBeenCalledWith(true);
    expect(channel.types()).not.toContain("response.cancel");
    expect(channel.types()).not.toContain("response.create");
    expect(channel.sent).toContainEqual({ type: "conversation.item.delete", item_id: "stranger" });
  });

  it("keeps going over a listener noise like mm-hm", async () => {
    await connect();
    botTalking();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.12, 500);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "mhm" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "mhm",
      transcript: "Mm-hm.",
    });
    expect(channel.types()).not.toContain("response.cancel");
    expect(channel.types()).not.toContain("response.create");
  });

  it("answers a normal turn as soon as its first words arrive", async () => {
    await connect();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.12, 800);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "turn" });
    expect(channel.types()).not.toContain("response.create");
    channel.emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "turn",
      delta: "What's",
    });
    expect(channel.types().at(-1)).toBe("response.create");
  });

  it("leaves turns to OpenAI when the session update did not take", async () => {
    const { link } = await connect();
    expect(link).not.toBeNull();
    channel.emit({
      type: "session.updated",
      session: { audio: { input: { turn_detection: { create_response: true } } } },
    });
    channel.sent = [];
    channel.emit({ type: "input_audio_buffer.speech_started" });
    feed(0.3, 150);
    channel.emit({ type: "input_audio_buffer.speech_stopped" });
    channel.emit({ type: "input_audio_buffer.committed", item_id: "x" });
    expect(channel.sent).toEqual([]);
  });

  it("hangs up when the voice calls end_call", async () => {
    const { onHangUp } = await connect();
    channel.emit({ type: "response.function_call_arguments.done", name: "end_call" });
    expect(onHangUp).toHaveBeenCalled();
  });
});
