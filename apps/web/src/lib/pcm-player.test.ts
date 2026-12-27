import { describe, expect, it } from "vitest";
import { PcmClip } from "./pcm-player.js";

function response(parts: number[][]) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(new Uint8Array(part));
        controller.close();
      },
    }),
  );
}

describe("PcmClip", () => {
  it("decodes little-endian 16-bit samples across chunk boundaries", async () => {
    // 0x4000 = 0.5, 0xC000 = -0.5; the second sample is split across two chunks.
    const clip = new PcmClip(response([[0x00, 0x40, 0x00], [0xc0]]), 24_000);
    const first = await clip.chunk(0);
    const second = await clip.chunk(1);
    expect([...(first ?? [])]).toEqual([0.5]);
    expect([...(second ?? [])]).toEqual([-0.5]);
    expect(await clip.chunk(2)).toBeNull();
    expect(clip.finished).toBe(true);
    expect(clip.seconds).toBeCloseTo(2 / 24_000);
  });

  it("calls back once the stream settles, so its deadline can be released", async () => {
    let settled = 0;
    const clip = new PcmClip(response([[0, 0]]), 24_000, () => {
      settled += 1;
    });
    await clip.buffer(10);
    expect(settled).toBe(1);
  });
});
