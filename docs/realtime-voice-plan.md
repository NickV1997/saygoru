# Real-time voice: what changed, and the plan for local voice

Goal: a call should feel like talking to a person on the phone, with any voice provider —
OpenAI, ElevenLabs, Cartesia, Fish, or a speech server we run ourselves.

## Two call paths

| Path | Used with | How a turn works |
|---|---|---|
| **Live (speech-to-speech)** | OpenAI | WebRTC straight to `gpt-realtime`. It hears, decides turns (semantic VAD) and speaks; anything needing tools goes to the agent through `ask_agent`. |
| **Turn-by-turn** | Every other provider, including self-hosted/local | Browser listens → turn ends → message to the agent → reply streamed sentence by sentence into TTS → played. |

Most providers, and every local setup, use the turn-by-turn path, so that is where most of
the work went.

## What changed (December 2026)

Methods borrowed from open-source voice agents (Pipecat, LiveKit Agents, Kyutai Unmute):

1. **Streaming speech** (Unmute, Pipecat). `VoiceProvider.synthesizeStream` returns raw
   24 kHz PCM as it is generated. `/api/voice/speak` streams it when the browser sends
   `stream: true`; the browser plays it through Web Audio from the first ~120 ms
   (`apps/web/src/lib/pcm-player.ts`). Implemented for OpenAI, ElevenLabs, Cartesia, Fish
   and self-hosted (OpenAI-compatible) servers. A provider without streaming (macOS), or
   a stream refused before its first byte, falls back to a whole clip automatically.
2. **First clause first** (Pipecat's text aggregator). A reply starts speaking at its
   first clause of ~24+ characters instead of waiting for a full stop
   (`createUtteranceStream({ firstClause: true })`).
3. **Adaptive end of turn** (LiveKit min/max endpointing, Smart Turn's idea in text).
   `callEndpointMs` waits 500 ms after a finished thought ("yes", "what's on my calendar
   today?") and up to 1.7 s when the caller trails off ("so I was thinking about, um").
   Fixed 750 ms before.
4. **False-interruption recovery** (LiveKit `resume_false_interruption`). Talking over
   the bot now pauses it; a real turn drops the reply, while a cough, laugh or "mm-hm"
   resumes it from the same word after 1.8 s.
5. **Backchannels are not interruptions** (Pipecat/NVIDIA backchannel handling).
   "Mm-hm", "yeah", "got it" never pause or cut a reply (`isBackchannel`).
6. **Human acknowledgements**. The fixed "Hold on a second, let me think." (spoken after
   850 ms, so on almost every turn) is gone. A varied, short phrase ("Mm, okay.", "Sure, one
   sec.") is pre-rendered at call start and spoken only if the reply has not started after
   1.4 s, never the same one twice running.
7. **Shorter echo guard**: 600 → 350 ms before the mic reopens after a reply.
8. **OpenAI live path**: `ask_agent` now wakes on the run's own completion event instead
   of polling the database every 400 ms (2 s poll kept only as a safety net).

Key files: `packages/core/src/turn-taking.ts`, `apps/web/src/lib/{call-session,call-feedback,tts,pcm-player,dictation}.ts`,
`apps/api/src/{voice,realtime-call}.ts`, `packages/adapters/src/*-voice.ts`, `openai-realtime.ts`.

## Plan: taking voice local

The turn-by-turn path is already provider-neutral, and the **Self-hosted** provider speaks
the OpenAI audio API. A local stack plugs in there with no code changes:

| Piece | Recommended local option | Notes |
|---|---|---|
| Text-to-speech | **Kokoro-FastAPI** (Kokoro-82M) | OpenAI-compatible, streams `pcm` — our streaming path works with it today. Fast on CPU, very fast on GPU. |
| Speech-to-text | **Speaches** (faster-whisper) | OpenAI-compatible `/v1/audio/transcriptions`. Also serves Kokoro/Piper TTS, so one server can cover both. |
| Higher-quality streaming STT+TTS | **Kyutai STT / TTS** (Unmute stack) | True streaming both ways with a built-in semantic VAD. Needs its own adapter (websocket protocol) — phase 3 below. |
| End-of-turn model | **Smart Turn v3** (Pipecat, BSD-2, ONNX, CPU) | Audio model that hears whether you finished. Phase 2 below. |
| Voice activity | **Silero VAD** (MIT, ONNX) | Runs in the browser (`@ricky0123/vad-web`); needed by Smart Turn. |

### Phases

1. **Now — works today.** Run Kokoro-FastAPI (TTS) and Speaches (STT) on the server box,
   add them as a Self-hosted voice in Settings → Voice. Calls get streaming PCM speech
   and all turn-taking improvements above.
2. **Audio end-of-turn (next).** Run Silero VAD + Smart Turn v3 in the browser with
   onnxruntime-web, fed by the same microphone stream. Replace `callEndpointMs` with
   "VAD says 200 ms of silence → ask Smart Turn → end turn if complete, else wait up to
   the max". The text heuristic stays as the fallback when the model cannot load.
   Model ~8 MB, CPU-only, a few ms per check.
3. **Streaming STT.** Today the server-transcription path records until silence, then
   uploads the whole clip. Stream audio to the server over a websocket and transcribe
   incrementally (Speaches / Kyutai STT), so the transcript is ready the moment the turn
   ends and interim words can drive barge-in on phones too.
4. **Local live path (optional).** Speaches implements an OpenAI-Realtime-compatible
   endpoint; pointing the existing live path at it (configurable base URL in
   `openai-realtime.ts`) would give a fully local speech-to-speech call. Verify its
   WebRTC/tool-calling support before relying on it.
5. **Preemptive generation (careful).** LiveKit starts the reply on the interim
   transcript before the turn ends. Our agent's tools have real side effects, so this is
   only safe as a tool-less draft that is discarded if the final transcript differs.
   Do last, and measure first.

### Things to keep in mind

- **Echo**: Chrome's echo cancellation does not cover audio played through Web Audio or
  `<audio>` on every platform. Wear headphones or rely on the echo filter
  (`spokenMemory`) plus barge-in thresholds; Silero VAD + Smart Turn will help.
- **GPU sizing**: Kokoro and faster-whisper `small`/`distil-large-v3` run together on a
  single consumer GPU with headroom; CPU-only works but adds latency to transcription.
- **Licensing**: Smart Turn (BSD-2), Silero (MIT), Kokoro (Apache-2.0),
  faster-whisper (MIT), Kyutai models (CC-BY-4.0). LiveKit's own turn-detector model is
  under a restrictive licence tied to LiveKit — do not copy it.
