import { describe, expect, it, vi } from "vitest";
import {
  OpenAiCompatibleVoiceProvider,
  serializeOpenAiCompatibleVoiceSecret,
} from "./openai-compatible-voice.js";
import { MAX_SYNTHESIZED_AUDIO_BYTES, pcmQueue, pcmResponseStream } from "./voice-http.js";

const ctx = {
  operationId: "voice",
  traceId: "voice",
  spaceId: "w",
  userId: "u",
  signal: new AbortController().signal,
};

function chunked(parts: number[][], headers: Record<string, string> = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new Uint8Array(part));
      controller.close();
    },
  });
  return new Response(body, { headers });
}

async function collect(chunks: AsyncIterable<Uint8Array>) {
  const out: number[][] = [];
  for await (const chunk of chunks) out.push([...chunk]);
  return out;
}

describe("pcmResponseStream", () => {
  it("only ever yields whole 16-bit samples, carrying odd bytes forward", async () => {
    const stream = pcmResponseStream(
      chunked([[1, 2, 3], [4, 5], [6]]),
      new AbortController().signal,
    );
    expect(stream.sampleRate).toBe(24_000);
    expect(await collect(stream.chunks)).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
  });

  it("refuses a stream larger than a clip may be", async () => {
    const big = new Array(MAX_SYNTHESIZED_AUDIO_BYTES / 2 + 2).fill(0);
    const stream = pcmResponseStream(chunked([big, big]), new AbortController().signal);
    await expect(collect(stream.chunks)).rejects.toThrow("too large");
  });
});

describe("pcmQueue", () => {
  it("delivers pushed chunks in order and ends cleanly", async () => {
    const queue = pcmQueue();
    const read = collect(queue.stream.chunks);
    queue.push(new Uint8Array([1, 2]));
    queue.push(new Uint8Array([3, 4]));
    queue.end();
    expect(await read).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("surfaces a failure after the chunks already queued", async () => {
    const queue = pcmQueue();
    queue.push(new Uint8Array([1, 2]));
    queue.end(new Error("socket closed"));
    const seen: number[][] = [];
    await expect(
      (async () => {
        for await (const chunk of queue.stream.chunks) seen.push([...chunk]);
      })(),
    ).rejects.toThrow("socket closed");
    expect(seen).toEqual([[1, 2]]);
  });
});

describe("self-hosted streaming speech", () => {
  const secret = serializeOpenAiCompatibleVoiceSecret(
    { baseUrl: "http://192.168.1.20:8880/v1", ttsModel: "kokoro" },
    undefined,
    { allowPrivate: true },
  );
  const provider = (fetchMock: ReturnType<typeof vi.fn>) =>
    new OpenAiCompatibleVoiceProvider({
      fetch: fetchMock as unknown as typeof fetch,
      allowPrivateEndpoint: true,
    });

  it("asks a Kokoro-style server for streamed PCM and reads its rate", async () => {
    const fetchMock = vi.fn(async () =>
      chunked([[0, 1, 2, 3]], { "content-type": "audio/pcm;rate=22050" }),
    );
    const stream = await provider(fetchMock).synthesizeStream(
      { text: "Hello there", voiceId: "af_heart", apiKey: secret },
      ctx,
    );
    const init = (fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ response_format: "pcm", stream: true, input: "Hello there" });
    expect(stream.sampleRate).toBe(22_050);
    expect(await collect(stream.chunks)).toEqual([[0, 1, 2, 3]]);
  });

  it("refuses a server that answers with MP3, so the caller falls back to a clip", async () => {
    const fetchMock = vi.fn(async () => chunked([[255, 251]], { "content-type": "audio/mpeg" }));
    await expect(
      provider(fetchMock).synthesizeStream(
        { text: "Hello", voiceId: "af_heart", apiKey: secret },
        ctx,
      ),
    ).rejects.toThrow("did not stream raw PCM");
  });
});
