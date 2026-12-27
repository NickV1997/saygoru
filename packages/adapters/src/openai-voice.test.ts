import { afterEach, expect, it, vi } from "vitest";
import { OpenAIVoiceProvider } from "./openai-voice.js";

const { sockets, FakeSocket } = vi.hoisted(() => {
  const { EventEmitter } = require("node:events") as typeof import("node:events");
  const sockets: InstanceType<typeof FakeSocket>[] = [];
  class FakeSocket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    sent: Array<Record<string, unknown>> = [];
    constructor(readonly url: string) {
      super();
      sockets.push(this);
      queueMicrotask(() => this.reply({ type: "session.created" }));
    }
    reply(event: Record<string, unknown>) {
      this.emit("message", Buffer.from(JSON.stringify(event)));
    }
    send(data: string) {
      const event = JSON.parse(data) as Record<string, unknown>;
      this.sent.push(event);
      if (event.type === "session.update") this.reply({ type: "session.updated" });
      if (event.type === "response.create") {
        this.reply({
          type: "response.output_audio.delta",
          delta: Buffer.from([1, 0, 2, 0]).toString("base64"),
        });
        this.reply({ type: "response.done", response: { status: "completed" } });
      }
    }
    close() {}
  }
  return { sockets, FakeSocket };
});

vi.mock("ws", () => ({ default: FakeSocket }));

const context = {
  operationId: "voice",
  traceId: "voice",
  spaceId: "test",
  userId: "test",
  signal: new AbortController().signal,
};

afterEach(() => {
  vi.unstubAllGlobals();
  sockets.length = 0;
});

it("reads text aloud with the realtime speech model in the chosen voice", async () => {
  const provider = new OpenAIVoiceProvider();
  expect((await provider.listVoices("test-key", context)).map((voice) => voice.id)).toContain(
    "marin",
  );

  const clip = await provider.synthesize(
    { apiKey: "test-key", voiceId: "cedar", text: "Hello" },
    context,
  );

  expect(sockets[0]?.url).toContain("model=gpt-realtime-2.1-mini");
  const [update, create] = sockets[0]?.sent ?? [];
  expect(update).toMatchObject({ session: { audio: { output: { voice: "cedar" } } } });
  expect(create).toMatchObject({
    response: { input: [{ content: [{ type: "input_text", text: "Hello" }] }] },
  });
  expect(clip.mimeType).toBe("audio/wav");
  expect(Buffer.from(clip.bytes.slice(0, 4)).toString()).toBe("RIFF");
  expect(clip.bytes.length).toBe(48);
});

it("speaks a retired voice as the default realtime voice", async () => {
  await new OpenAIVoiceProvider().synthesize(
    { apiKey: "test-key", voiceId: "onyx", text: "Hi" },
    context,
  );
  expect(sockets[0]?.sent[0]).toMatchObject({ session: { audio: { output: { voice: "marin" } } } });
});

it("transcribes with the current transcription model", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ text: " hello " }));
  vi.stubGlobal("fetch", fetchMock);
  const result = await new OpenAIVoiceProvider().transcribe(
    { apiKey: "test-key", audio: new Uint8Array([1]), mimeType: "audio/webm" },
    context,
  );
  expect(result.text).toBe("hello");
  expect((fetchMock.mock.calls[0]![1].body as FormData).get("model")).toBe("gpt-transcribe");
});
