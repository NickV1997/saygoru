import { t } from "@lingui/core/macro";
import type { SettingsScope } from "@saygoru/contracts";
import {
  readVoiceAudio,
  readVoiceError,
  requestDeadline,
  VOICE_RESPONSE_TIMEOUT_MS,
  withAbort,
} from "@saygoru/core";
import { PcmClip, playPcmClip } from "./pcm-player.js";
import { rpc, selectedSpaceId, withSpaceHeaders } from "./rpc.js";
import { errorText, voiceAccountErrorText } from "./user-error.js";

export type SpeechStatus = "idle" | "preparing" | "speaking";

export interface SpeechSnapshot {
  status: SpeechStatus;
  botId?: string;
  messageId?: string;
  caption?: string;
  error?: string;
}

interface SpeakOptions {
  spaceId?: string | null;
  /** Which copy of the voice settings to use; omitted means whichever applies in the space. */
  scope?: SettingsScope;
  voiceId?: string;
  botId?: string;
  messageId?: string;
}

/** A reply spoken while it streams: push utterances as they complete, then end it. */
export interface SpeechStream {
  push(...utterances: string[]): void;
  end(): void;
}

const IDLE: SpeechSnapshot = { status: "idle" };

/** Rendered speech: a whole clip for the audio element, or PCM still streaming in. */
type Clip = { blob: Blob; pcm?: never } | { pcm: PcmClip; blob?: never };

function audioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  return (
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

/** A tenth of a second of silence as a WAV, played to unlock the player inside a tap. */
function silentWav(): string {
  const samples = 800;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

export class Speaker {
  private snapshot: SpeechSnapshot = IDLE;
  private watchers = new Set<(s: SpeechSnapshot) => void>();
  private token = 0;
  private audio: HTMLAudioElement | null = null;
  /**
   * One player for every clip. Mobile browsers (and Brave everywhere) only let a player make
   * sound once a tap has started it, so a fresh player per clip stays silent on a call.
   */
  private player: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;
  private settlePlayback: ((finished: boolean) => void) | null = null;
  private request: AbortController | null = null;
  /** Plays streamed speech. Started inside a tap, like the audio element. */
  private context: AudioContext | null = null;
  /** The caller may be cutting in: playback holds still until `resume` or `stop`. */
  private paused = false;
  private unpause: Array<() => void> = [];
  /** Clips rendered ahead of time, such as a call's acknowledgements, keyed by text. */
  private prefetched = new Map<string, Promise<Clip>>();
  /** Streamed speech plays through here, so the level meter hears it too. */
  private output: GainNode | null = null;
  /** Measures how loud the voice is right now, for an avatar that talks along. */
  private analyser: AnalyserNode | null = null;
  private levelSamples: Float32Array<ArrayBuffer> | null = null;
  /** Taps the audio element or live call stream into the meter without rerouting it. */
  private tap: MediaStreamAudioSourceNode | null = null;

  subscribe(fn: (s: SpeechSnapshot) => void): () => void {
    this.watchers.add(fn);
    fn(this.snapshot);
    return () => {
      this.watchers.delete(fn);
    };
  }

  get state(): SpeechSnapshot {
    return this.snapshot;
  }

  private set(next: SpeechSnapshot) {
    this.snapshot = next;
    for (const watcher of [...this.watchers]) watcher(next);
  }

  isSpeaking(messageId?: string): boolean {
    if (this.snapshot.status === "idle") return false;
    return messageId ? this.snapshot.messageId === messageId : true;
  }

  stop() {
    this.duck(false);
    this.token += 1;
    this.request?.abort();
    this.request = null;
    this.release();
    if (this.settlePlayback) this.settlePlayback(false);
    else this.teardownAudio();
    if (this.snapshot.status !== "idle" || this.snapshot.error) this.set(IDLE);
  }

  /**
   * Holds the reply where it is, as a person stops talking when someone starts to speak.
   * `resume` carries on from the same word; `stop` drops it. Returns false when idle.
   */
  pause(): boolean {
    if (this.snapshot.status === "idle" || this.paused) return false;
    this.paused = true;
    if (this.audio && !this.audio.srcObject) this.audio.pause();
    void this.context?.suspend().catch(() => undefined);
    return true;
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.audio && !this.audio.srcObject && this.audio.src) {
      void Promise.resolve(this.audio.play()).catch(() => undefined);
    }
    this.release();
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Lets playback continue and wakes anything waiting for the pause to end. */
  private release() {
    this.paused = false;
    if (this.context?.state === "suspended") void this.context.resume().catch(() => undefined);
    const waiting = this.unpause;
    this.unpause = [];
    for (const wake of waiting) wake();
  }

  private whilePaused(): Promise<void> {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve) => this.unpause.push(resolve));
  }

  /** A running Web Audio context, created and started inside the tap that unlocks sound. */
  private ensureContext(): AudioContext | null {
    if (this.context && this.context.state !== "closed") {
      if (this.context.state === "suspended" && !this.paused) {
        void this.context.resume().catch(() => undefined);
      }
      return this.context;
    }
    const Ctor = audioContextCtor();
    if (!Ctor) return null;
    try {
      this.context = new Ctor();
      void this.context.resume().catch(() => undefined);
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0;
      this.levelSamples = new Float32Array(this.analyser.fftSize);
      this.output = this.context.createGain();
      this.output.connect(this.context.destination);
      this.output.connect(this.analyser);
    } catch {
      this.context = null;
      this.analyser = null;
      this.output = null;
    }
    return this.context;
  }

  /**
   * How loud the voice is right now, as RMS of the last ~20 ms (0 when silent or
   * unmeasurable). Read every frame by the call screen's avatar; no allocation per read.
   */
  level(): number {
    const analyser = this.analyser;
    const samples = this.levelSamples;
    if (!analyser || !samples || (this.snapshot.status === "idle" && !this.audio?.srcObject))
      return 0;
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    // The newest ~20 ms is enough to follow syllables.
    const from = Math.max(0, samples.length - 480);
    for (let i = from; i < samples.length; i += 1) sum += (samples[i] ?? 0) ** 2;
    return Math.sqrt(sum / (samples.length - from));
  }

  /** Meters a media stream (the live call's voice, or the audio element's capture). */
  private meter(stream: MediaStream | null | undefined) {
    this.tap?.disconnect();
    this.tap = null;
    if (!stream || !this.context || !this.analyser || !stream.getAudioTracks().length) return;
    try {
      this.tap = this.context.createMediaStreamSource(stream);
      // Into the meter only: the element itself still plays the sound.
      this.tap.connect(this.analyser);
    } catch {
      this.tap = null;
    }
  }

  /** The element's own output as a stream, where the browser offers one (not Safari). */
  private meterElement(audio: HTMLAudioElement) {
    const capture = (audio as HTMLAudioElement & { captureStream?: () => MediaStream })
      .captureStream;
    if (typeof capture !== "function") return;
    try {
      this.meter(capture.call(audio));
    } catch {
      // Unmeasurable: the avatar falls back to its own talking rhythm.
    }
  }

  /** Streamed speech needs Web Audio that a tap has already allowed to play. */
  private canStream(): boolean {
    return (
      this.context?.state === "running" || (this.paused && this.context?.state === "suspended")
    );
  }

  /**
   * Renders short phrases ahead of time, so saying one later costs no round trip. Used for
   * a call's acknowledgements, which must land the moment a turn turns out to be slow.
   */
  prefetch(texts: readonly string[], opts: SpeakOptions = {}) {
    const spaceId = opts.spaceId ?? selectedSpaceId();
    for (const text of texts) {
      if (this.prefetched.has(text)) continue;
      const clip = this.render(text, opts, new AbortController().signal, spaceId, false);
      clip.catch(() => this.prefetched.delete(text));
      this.prefetched.set(text, clip);
    }
  }

  clearPrefetched() {
    this.prefetched.clear();
  }

  private element(): HTMLAudioElement {
    this.player ??= new Audio();
    return this.player;
  }

  /**
   * Call synchronously from the tap that starts a call: plays a moment of silence so the
   * player may speak later replies that arrive with no tap behind them.
   */
  unlock() {
    this.ensureContext();
    if (this.audio || typeof Audio === "undefined") return;
    const player = this.element();
    player.src = silentWav();
    try {
      void Promise.resolve(player.play()).catch(() => undefined);
    } catch {
      // A player that cannot start here still speaks wherever taps are not required.
    }
  }

  /** Plays a live call's incoming voice on the unlocked player until `stop`. */
  /**
   * Lowers whatever is playing while the caller may be cutting in, as a person trails off
   * when someone starts to speak. Phones that fix media volume (iOS) simply keep it.
   */
  duck(ducked: boolean) {
    const volume = ducked ? 0.3 : 1;
    if (this.audio) this.audio.volume = volume;
    if (this.output) this.output.gain.value = volume;
  }

  playStream(stream: MediaStream) {
    this.stop();
    const player = this.element();
    player.srcObject = stream;
    this.audio = player;
    this.ensureContext();
    this.meter(stream);
    try {
      void Promise.resolve(player.play()).catch(() => undefined);
    } catch {
      // Nothing to recover: the call's audio stays silent rather than failing the call.
    }
  }

  private teardownAudio() {
    this.tap?.disconnect();
    this.tap = null;
    if (this.audio) {
      this.audio.srcObject = null;
      this.audio.pause();
      // Clearing src with an empty string queues an error that could end the next clip.
      this.audio.removeAttribute("src");
      this.audio = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  /** Resolves with this request's failure text; stopping or superseding it resolves with none. */
  async speak(text: string, opts: SpeakOptions = {}): Promise<string | undefined> {
    this.stop();
    const mine = this.token;
    const controller = new AbortController();
    this.request = controller;
    const live = () => this.token === mine && !controller.signal.aborted;
    const spaceId = opts.spaceId ?? selectedSpaceId();

    this.set({ status: "preparing", botId: opts.botId, messageId: opts.messageId });
    this.ensureContext();
    const ready = this.prefetched.get(text);
    if (ready) {
      let clip: Clip | null = null;
      try {
        clip = await ready;
      } catch {
        // Rendered ahead and failed: say it the ordinary way below.
      }
      if (clip) {
        if (!live()) return;
        this.set({
          status: "speaking",
          botId: opts.botId,
          messageId: opts.messageId,
          caption: text,
        });
        await this.play(clip, live);
        if (live()) this.set(IDLE);
        if (this.request === controller) this.request = null;
        return;
      }
    }
    let utterances: string[];
    try {
      utterances = await withAbort(
        this.prepare(text, opts, controller.signal, spaceId),
        controller.signal,
      );
    } catch (error) {
      const failure = live() ? errorText(error) : undefined;
      if (failure) this.set({ ...IDLE, error: failure });
      if (this.request === controller) this.request = null;
      return failure;
    }
    if (!live()) return;
    if (!utterances.length) {
      this.set(IDLE);
      if (this.request === controller) this.request = null;
      return;
    }

    type Rendered = { clip: Clip; error?: never } | { clip?: never; error: unknown };
    const render = (utterance: string): Promise<Rendered> =>
      this.render(utterance, opts, controller.signal, spaceId).then(
        (clip) => ({ clip }),
        (error: unknown) => ({ error }),
      );
    let next: Promise<Rendered> | null = render(utterances[0] ?? "");
    for (let i = 0; i < utterances.length; i += 1) {
      const current = next;
      next = i + 1 < utterances.length ? render(utterances[i + 1] ?? "") : null;
      if (!current) break;
      const rendered = await current;
      if ("error" in rendered) {
        const failure = live() ? errorText(rendered.error) : undefined;
        if (failure) this.set({ ...IDLE, error: failure });
        if (this.request === controller) this.request = null;
        return failure;
      }
      if (!live()) return;
      this.set({
        status: "speaking",
        botId: opts.botId,
        messageId: opts.messageId,
        caption: utterances[i],
      });
      const finished = await this.play(rendered.clip, live);
      if (!finished || !live()) {
        if (live()) this.set(IDLE);
        if (this.request === controller) this.request = null;
        return;
      }
    }
    if (live()) this.set(IDLE);
    if (this.request === controller) this.request = null;
  }

  /**
   * Speaks a reply while it is still being written: each pushed utterance is synthesized at
   * once and played in order. It stays speaking between utterances until `end`, so a pause
   * in the writing never reads as the reply being over.
   */
  stream(opts: SpeakOptions = {}): SpeechStream {
    this.stop();
    const mine = this.token;
    const controller = new AbortController();
    this.request = controller;
    const live = () => this.token === mine && !controller.signal.aborted;
    const spaceId = opts.spaceId ?? selectedSpaceId();
    this.ensureContext();
    const utterances: string[] = [];
    const renders: Promise<Clip>[] = [];
    let ended = false;
    let wake: (() => void) | null = null;
    const notify = () => {
      wake?.();
      wake = null;
    };
    controller.signal.addEventListener("abort", notify);
    this.set({ status: "preparing", botId: opts.botId, messageId: opts.messageId });

    const finish = (error?: unknown) => {
      if (live()) this.set(error === undefined ? IDLE : { ...IDLE, error: errorText(error) });
      if (this.request === controller) this.request = null;
    };
    void (async () => {
      for (let index = 0; live(); ) {
        const pending = renders[index];
        if (!pending) {
          if (ended) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        let clip: Clip;
        try {
          clip = await pending;
        } catch (error) {
          return finish(live() ? error : undefined);
        }
        if (!live()) return;
        this.set({
          status: "speaking",
          botId: opts.botId,
          messageId: opts.messageId,
          caption: utterances[index],
        });
        index += 1;
        if (!(await this.play(clip, live))) return finish();
      }
      finish();
    })();

    return {
      push: (...next) => {
        if (!live() || ended) return;
        for (const utterance of next) {
          if (!utterance.trim()) continue;
          utterances.push(utterance);
          const render = this.render(utterance, opts, controller.signal, spaceId);
          // Played in order later; an early failure must not surface as unhandled.
          render.catch(() => undefined);
          renders.push(render);
        }
        notify();
      },
      end: () => {
        ended = true;
        notify();
      },
    };
  }

  private async prepare(
    text: string,
    opts: SpeakOptions,
    signal: AbortSignal,
    spaceId: string | null,
  ): Promise<string[]> {
    const body = await rpc.voice.prepare(
      { text, voiceId: opts.voiceId, botId: opts.botId, scope: opts.scope },
      { signal, context: { spaceId } },
    );
    if (!body.ready) {
      throw new Error(t`Add a voice provider key and pick a voice in Voice settings.`);
    }
    return body.utterances ?? [];
  }

  private async render(
    text: string,
    opts: SpeakOptions,
    signal: AbortSignal,
    spaceId: string | null,
    stream = this.canStream(),
  ): Promise<Clip> {
    const deadline = requestDeadline(
      VOICE_RESPONSE_TIMEOUT_MS,
      t`Voice request timed out.`,
      signal,
    );
    let streaming = false;
    try {
      const res = await withAbort(
        fetch("/api/voice/speak", {
          method: "POST",
          headers: withSpaceHeaders({ "content-type": "application/json" }, spaceId),
          credentials: "include",
          body: JSON.stringify({
            text,
            voiceId: opts.voiceId,
            botId: opts.botId,
            scope: opts.scope,
            ...(stream ? { stream: true } : {}),
          }),
          signal: deadline.signal,
        }),
        deadline.signal,
      );
      if (!res.ok) {
        const body = await readVoiceError(res, deadline.signal);
        throw new Error(voiceAccountErrorText(body) ?? body.error ?? "");
      }
      const type = res.headers.get("content-type") ?? "audio/mpeg";
      if (type.startsWith("audio/pcm")) {
        const rate = Number(res.headers.get("x-audio-sample-rate") ?? /rate=(\d+)/.exec(type)?.[1]);
        streaming = true;
        // The deadline keeps bounding the stream until its last byte.
        return {
          pcm: new PcmClip(res, Number.isFinite(rate) && rate > 0 ? rate : 24_000, () =>
            deadline.dispose(),
          ),
        };
      }
      const bytes = await readVoiceAudio(res, deadline.signal);
      return { blob: new Blob([new Uint8Array(bytes)], { type }) };
    } finally {
      if (!streaming) deadline.dispose();
    }
  }

  private async play(clip: Clip, live: () => boolean): Promise<boolean> {
    // A reply paused for the caller does not start its next sentence until it resumes.
    await this.whilePaused();
    if (!live()) return false;
    if (clip.pcm) {
      const context = this.ensureContext();
      if (!context) return false;
      this.teardownAudio();
      let settle: (() => void) | null = null;
      const finished = await playPcmClip(
        context,
        clip.pcm,
        live,
        (stopClip) => {
          const mine = () => {
            if (this.settlePlayback === mine) this.settlePlayback = null;
            stopClip();
          };
          settle = mine;
          this.settlePlayback = mine;
        },
        this.output ?? context.destination,
      );
      if (settle && this.settlePlayback === settle) this.settlePlayback = null;
      return finished;
    }
    return this.playBlob(clip.blob, live);
  }

  private playBlob(blob: Blob, live: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      if (!live()) return resolve(false);
      this.teardownAudio();
      const url = URL.createObjectURL(blob);
      const audio = this.element();
      audio.src = url;
      this.audio = audio;
      this.objectUrl = url;
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        if (this.settlePlayback === done) this.settlePlayback = null;
        if (this.audio === audio) this.teardownAudio();
        resolve(ok);
      };
      this.settlePlayback = done;
      audio.onended = () => done(true);
      audio.onerror = () => done(false);
      audio
        .play()
        .then(() => {
          if (this.audio === audio && this.context) this.meterElement(audio);
        })
        .catch(() => done(false));
    });
  }
}

export const speaker = new Speaker();
