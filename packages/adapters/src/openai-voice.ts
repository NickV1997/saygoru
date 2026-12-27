import type {
  AdapterContext,
  AdapterDescriptor,
  RealtimeVoiceCall,
  RealtimeVoiceRequest,
  SpeechClip,
  SpeechPcmStream,
  VoiceCapabilities,
  VoiceInfo,
  VoiceProvider,
  VoiceSynthesizeRequest,
  VoiceTranscribeRequest,
  VoiceVerifyResult,
} from "@saygoru/adapter-kit";
import {
  startOpenAiRealtimeCall,
  streamWithOpenAiRealtime,
  synthesizeWithOpenAiRealtime,
} from "./openai-realtime.js";
import {
  readVoiceJson,
  speechUploadName,
  verifyVoiceHttpGet,
  voiceDeadline,
  voiceRequestError,
} from "./voice-http.js";

const API = "https://api.openai.com/v1";
const STT_MODEL = "gpt-transcribe";

/** The voices OpenAI's realtime models speak; a saved older voice speaks as Marin. */
const OPENAI_VOICES: VoiceInfo[] = [
  { id: "alloy", label: "Alloy", description: "Neutral" },
  { id: "ash", label: "Ash", description: "Clear" },
  { id: "ballad", label: "Ballad", description: "Warm" },
  { id: "cedar", label: "Cedar" },
  { id: "coral", label: "Coral", description: "Bright" },
  { id: "echo", label: "Echo", description: "Even" },
  { id: "marin", label: "Marin" },
  { id: "sage", label: "Sage", description: "Calm" },
  { id: "shimmer", label: "Shimmer", description: "Soft" },
  { id: "verse", label: "Verse", description: "Expressive" },
];

export class OpenAIVoiceProvider implements VoiceProvider {
  describe(): AdapterDescriptor<VoiceCapabilities> {
    return {
      id: "openai",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { catalog: true, synthesize: true, transcribe: true, realtime: true },
    };
  }

  startRealtime(
    request: RealtimeVoiceRequest,
    context: AdapterContext,
  ): Promise<RealtimeVoiceCall> {
    return startOpenAiRealtimeCall(request, context);
  }

  async verify(apiKey: string, context: AdapterContext): Promise<VoiceVerifyResult> {
    return verifyVoiceHttpGet({
      url: `${API}/models`,
      headers: { authorization: `Bearer ${apiKey}` },
      signal: context.signal,
      provider: "OpenAI",
    });
  }

  async listVoices(_apiKey: string, _context: AdapterContext): Promise<VoiceInfo[]> {
    return OPENAI_VOICES;
  }

  async synthesize(request: VoiceSynthesizeRequest, context: AdapterContext): Promise<SpeechClip> {
    return synthesizeWithOpenAiRealtime(
      request,
      voiceDeadline(request.signal ?? context.signal, 60_000),
    );
  }

  async synthesizeStream(
    request: VoiceSynthesizeRequest,
    context: AdapterContext,
  ): Promise<SpeechPcmStream> {
    return streamWithOpenAiRealtime(
      request,
      voiceDeadline(request.signal ?? context.signal, 60_000),
    );
  }

  async transcribe(
    request: VoiceTranscribeRequest,
    context: AdapterContext,
  ): Promise<{ text: string }> {
    const form = new FormData();
    form.set("model", STT_MODEL);
    form.set(
      "file",
      new Blob([new Uint8Array(request.audio)], { type: request.mimeType || "audio/webm" }),
      speechUploadName(request.mimeType),
    );
    const res = await fetch(`${API}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${request.apiKey}` },
      body: form,
      signal: voiceDeadline(request.signal ?? context.signal, 60_000),
    });
    const body = await readVoiceJson(res, { requireValid: res.ok });
    if (!res.ok) throw voiceRequestError(res.status, "OpenAI", "transcribing", body);
    return { text: String((body as { text?: unknown } | null)?.text ?? "").trim() };
  }
}
