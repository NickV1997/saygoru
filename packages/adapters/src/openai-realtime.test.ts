import { describe, expect, it } from "vitest";
import { openAiRealtimeSession, realtimeEventFrom } from "./openai-realtime.js";

describe("openAiRealtimeSession", () => {
  const tool = { name: "ask_agent", description: "Ask.", parameters: { type: "object" } };

  it("starts the call with the persona, tools and semantic turn detection", () => {
    const session = openAiRealtimeSession({
      voiceId: "cedar",
      instructions: "Be kind.",
      tools: [tool],
    });
    expect(session).toMatchObject({
      type: "realtime",
      instructions: "Be kind.",
      audio: { input: { turn_detection: { type: "semantic_vad" } }, output: { voice: "cedar" } },
      tools: [{ type: "function", name: "ask_agent", description: "Ask." }],
    });
  });

  it("falls back to a realtime voice when the saved voice is a speech-only one", () => {
    const session = openAiRealtimeSession({ voiceId: "fable", instructions: "", tools: [] });
    expect(session.audio.output.voice).toBe("marin");
  });
});

describe("realtimeEventFrom", () => {
  it("maps transcripts, tool calls and the end of a response", () => {
    expect(
      realtimeEventFrom({
        type: "conversation.item.input_audio_transcription.completed",
        transcript: " Check my mail ",
      }),
    ).toEqual({ type: "user.transcript", text: "Check my mail" });
    expect(
      realtimeEventFrom({
        type: "response.output_audio_transcript.done",
        response_id: "resp_1",
        transcript: "One moment.",
      }),
    ).toEqual({ type: "assistant.transcript", responseId: "resp_1", text: "One moment." });
    expect(
      realtimeEventFrom({
        type: "response.function_call_arguments.done",
        response_id: "resp_1",
        call_id: "call_1",
        name: "ask_agent",
        arguments: '{"request":"check my mail"}',
      }),
    ).toEqual({
      type: "tool.call",
      responseId: "resp_1",
      callId: "call_1",
      name: "ask_agent",
      arguments: '{"request":"check my mail"}',
    });
    expect(realtimeEventFrom({ type: "response.done", response: { id: "resp_1" } })).toEqual({
      type: "response.done",
      responseId: "resp_1",
      relay: false,
    });
    expect(
      realtimeEventFrom({
        type: "response.created",
        response: { id: "resp_2", metadata: { saygoru_relay: "1" } },
      }),
    ).toEqual({ type: "response.created", responseId: "resp_2", relay: true });
    expect(realtimeEventFrom({ type: "input_audio_buffer.speech_started" })).toEqual({
      type: "user.speaking",
      speaking: true,
    });
    expect(realtimeEventFrom({ type: "output_audio_buffer.stopped" })).toEqual({
      type: "assistant.speaking",
      speaking: false,
    });
    expect(
      realtimeEventFrom({
        type: "error",
        error: { message: "busy", code: "conversation_already_has_active_response" },
      }),
    ).toEqual({ type: "error", message: "busy", code: "conversation_already_has_active_response" });
    expect(realtimeEventFrom({ type: "error", error: { message: "nope" } })).toEqual({
      type: "error",
      message: "nope",
    });
  });

  it("ignores empty transcripts and events the relay does not read", () => {
    expect(
      realtimeEventFrom({
        type: "conversation.item.input_audio_transcription.completed",
        transcript: " ",
      }),
    ).toBeNull();
    expect(realtimeEventFrom({ type: "input_audio_buffer.committed" })).toBeNull();
  });
});
