/**
 * Streamed speech: raw 16-bit PCM read from a response while it is still arriving, and
 * played through Web Audio from the first chunk. This is what lets a call's reply start
 * speaking a few hundred milliseconds after synthesis begins, instead of after the
 * whole clip has rendered and downloaded.
 */

/** Audio buffered before playback starts, so a slow network does not stutter the first word. */
const START_BUFFER_SECONDS = 0.12;
/** Lead time when scheduling, so a chunk never starts in the past. */
const SCHEDULE_LEAD_SECONDS = 0.03;

/** A PCM response being read in the background; chunks are decoded to float samples. */
export class PcmClip {
  private chunks: Float32Array[] = [];
  private done = false;
  private failure: unknown = null;
  private wake: (() => void) | null = null;
  private buffered = 0;

  constructor(
    response: Response,
    readonly sampleRate: number,
    private readonly onSettled: () => void = () => undefined,
  ) {
    void this.read(response);
  }

  private notify() {
    this.wake?.();
    this.wake = null;
  }

  private async read(response: Response) {
    const reader = response.body?.getReader();
    if (!reader) {
      this.finish(new Error("Speech arrived without audio."));
      return;
    }
    let carry: number | null = null;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        let bytes = value;
        if (carry !== null) {
          bytes = new Uint8Array(value.length + 1);
          bytes[0] = carry;
          bytes.set(value, 1);
          carry = null;
        }
        const whole = bytes.length - (bytes.length % 2);
        if (whole < bytes.length) carry = bytes[bytes.length - 1] ?? 0;
        if (!whole) continue;
        const view = new DataView(bytes.buffer, bytes.byteOffset, whole);
        const samples = new Float32Array(whole / 2);
        for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32768;
        this.chunks.push(samples);
        this.buffered += samples.length;
        this.notify();
      }
      this.finish(null);
    } catch (error) {
      this.finish(error);
    }
  }

  private finish(error: unknown) {
    this.done = true;
    this.failure = error;
    this.onSettled();
    this.notify();
  }

  /** Seconds of audio received so far. */
  get seconds(): number {
    return this.buffered / this.sampleRate;
  }

  get finished(): boolean {
    return this.done;
  }

  /** The chunk at `index`, waiting for it to arrive; null once the clip has ended. */
  async chunk(index: number): Promise<Float32Array | null> {
    while (true) {
      const ready = this.chunks[index];
      if (ready) return ready;
      if (this.failure) throw this.failure;
      if (this.done) return null;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  /** Resolves once `seconds` of audio arrived or the clip ended. */
  async buffer(seconds: number): Promise<void> {
    while (!this.done && this.seconds < seconds) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    if (this.failure && !this.chunks.length) throw this.failure;
  }
}

/**
 * Plays a clip on `context` as its chunks arrive, scheduling each right after the last.
 * Resolves true when every chunk played, false when `live` turned false or `stop` ran.
 * `onStop` receives a function that silences the clip immediately.
 */
export async function playPcmClip(
  context: AudioContext,
  clip: PcmClip,
  live: () => boolean,
  onStop: (stop: () => void) => void,
  /** Where the audio goes; the speaker's output also feeds its level meter. */
  destination: AudioNode = context.destination,
): Promise<boolean> {
  const sources = new Set<AudioBufferSourceNode>();
  let stopped = false;
  let settle: ((finished: boolean) => void) | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const source of sources) {
      try {
        source.stop();
      } catch {
        // Not started yet or already ended.
      }
      source.disconnect();
    }
    sources.clear();
    settle?.(false);
  };
  onStop(stop);

  await clip.buffer(START_BUFFER_SECONDS);
  if (stopped || !live()) {
    stop();
    return false;
  }
  let at = context.currentTime + SCHEDULE_LEAD_SECONDS;
  for (let index = 0; ; index += 1) {
    const samples = await clip.chunk(index);
    if (stopped || !live()) {
      stop();
      return false;
    }
    if (!samples) break;
    const buffer = context.createBuffer(1, samples.length, clip.sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    // An underrun (network slower than speech) resumes right away rather than in the past.
    at = Math.max(at, context.currentTime + SCHEDULE_LEAD_SECONDS);
    source.start(at);
    at += buffer.duration;
    sources.add(source);
    source.onended = () => {
      sources.delete(source);
      source.disconnect();
    };
  }
  if (stopped) return false;
  // Every chunk is scheduled: finish when the last one has played.
  const last = [...sources].at(-1);
  if (!last) return true;
  return new Promise<boolean>((resolve) => {
    settle = resolve;
    last.addEventListener("ended", () => {
      if (!stopped) resolve(true);
    });
  });
}
