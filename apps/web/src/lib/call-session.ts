import { t } from "@lingui/core/macro";
import type { BotAvatarSet, ProductEvent, ThreadMessage, ThreadSnapshot } from "@saygoru/contracts";
import type { CallExchange, UtteranceStream } from "@saygoru/core";
import {
  CALL_ENDPOINT_DEFAULT_MS,
  CALL_FAREWELL_TIMEOUT_MS,
  callClientNonce,
  callEndpointMs,
  createCallSendTracker,
  createInterimBargeIn,
  createUtteranceStream,
  errorStatus,
  FALSE_INTERRUPTION_MS,
  isCallBargeIn,
  isFarewell,
  isSecretAskBlock,
  newClientId,
  progressMessageText,
  runThreadSubscription,
  speechFromBlocks,
  spokenDecision,
  spokenMemory,
} from "@saygoru/core";
import { getGlobalBroadcastChannel } from "better-auth/client";
import { useSyncExternalStore } from "react";
import { createCallFeedback } from "./call-feedback.js";
import { pickUp } from "./call-pickup.js";
import { dictation } from "./dictation.js";
import {
  newLogoAvatarActivitySource,
  openLogoAvatarActivityFeed,
  webLogoAvatarActivity,
} from "./logo-avatar-activity.js";
import { reportClientError } from "./monitoring";
import type { RealtimeVoiceLink } from "./realtime-voice.js";
import { connectRealtimeVoice } from "./realtime-voice.js";
import { recheckSessionOnUnauthorized, rpc, selectedSpaceId } from "./rpc.js";
import { isThreadSnapshotEvent, reduceThreadSnapshot } from "./thread-events.js";
import type { SpeechStream } from "./tts.js";
import { speaker } from "./tts.js";
import { errorText } from "./user-error";

/** `ringing` until the call picks up; the rest describe the conversation. */
type CallPhase = "ringing" | "listening" | "thinking" | "speaking";

export interface CallState {
  botId: string;
  botName: string;
  botColor: string;
  botAvatarSet?: BotAvatarSet;
  /** When the call picked up; null while it is still ringing. */
  connectedAt: number | null;
  phase: CallPhase;
  muted: boolean;
  /** The call window is tucked away; the call keeps running. */
  minimized: boolean;
  transcriptOpen: boolean;
  caption: string;
  heard: string;
  exchanges: CallExchange[];
  /** The caller is talking right now, so the bot's avatar can nod along. */
  callerSpeaking: boolean;
}

const RUN_ACTIVE = ["running", "queued", "leased"];
/**
 * Quiet gap between the last audio frame and opening the microphone.
 * ponytail: one fixed delay for every room and output device; make it adaptive only
 * if a measured tail actually outruns it.
 */
export const ECHO_GUARD_MS = 350;
/**
 * Default quiet gap that ends the caller's turn. The live window adapts to what was said
 * (`callEndpointMs`): quick after a finished thought, patient after a trailing one.
 */
export const CALL_ENDPOINT_MS = CALL_ENDPOINT_DEFAULT_MS;
/** Longest sign-out waits for pending hang-ups while the session still exists. */
export const SIGN_OUT_HANG_UP_MS = 3_000;
/** A live voice that hung up but never said its goodbye still ends the call after this. */
export const LIVE_HANG_UP_FALLBACK_MS = 10_000;
/**
 * The last signed-in user a tab confirmed. Signing in elsewhere sends no Better Auth message,
 * so other tabs learn of a new account from this key's storage event.
 */
export const SIGNED_IN_USER_KEY = "saygoru.signedInUser";
let state: CallState | null = null;
/** The signed-in user this page belongs to; undefined until the session first resolves. */
let identity: string | null | undefined;
/** Other tabs' sign-outs and account changes are watched once a user is signed in. */
let watchingOtherTabs = false;
/** The page is being left for a new session: an answer arriving before it unloads starts nothing. */
let leaving = false;
/** Shared by every message this call sends, so the thread can group one call's exchange. */
let callId = "";
/** Cancels the ringing of a call that is hung up before it picks up. */
let pickup: AbortController | null = null;
/** The bot's opening is playing: nothing else is spoken and the mic waits for it. */
let openingPending = false;
/** Requests for this call that must persist before its server-side hang-up. */
const callSends = createCallSendTracker();
/** Server-side hang-ups still waiting on sends or in flight. */
const hangUps = new Set<Promise<void>>();
/** Bumped when the session ends: a hang-up still queued then would run signed out or as someone else. */
let sessionEpoch = 0;
let transcribe: boolean | undefined;
let thread: ThreadSnapshot | null = null;
let feed: {
  controller: AbortController;
  load: () => Promise<ThreadSnapshot | null>;
} | null = null;
/** Every bot message already spoken this call: a streaming message updates many times. */
const spokenMessageIds = new Set<string>();
let unsubSpeech: (() => void) | null = null;
let unsubDictation: (() => void) | null = null;
let hangUpAfterReply = false;
/** The bot hung up itself: its farewell is the last thing this call speaks. */
let botEndedCall = false;
let hangUpTimer: ReturnType<typeof setTimeout> | null = null;
/** Pending echo guard: the microphone stays shut until it fires. */
let guardTimer: ReturnType<typeof setTimeout> | null = null;
/** Whether dictation is running, so playback can leave it open instead of restarting it. */
let micOpen = false;
/** The caller cut the reply off: there is no tail left to wait out before listening. */
let bargedIn = false;
/** A turn is in flight: its reply must be spoken even if the mic reopened meanwhile. */
let awaitingReply = false;
/** The reply to the caller's turn, spoken sentence by sentence while the bot still writes it. */
let replyStream: { raw: string; text: UtteranceStream; speech: SpeechStream | null } | null = null;
/**
 * The caller started talking over the reply: it is paused, not dropped. A real turn stops
 * it for good; a cough, a laugh or "mm-hm" lets it carry on from the same word.
 */
let heldForCaller = false;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
/** The call runs on a live voice: it holds the conversation and the bot does the work. */
let live: RealtimeVoiceLink | null = null;
let liveSpeaking = false;
let callerTalking = false;
let feedback: ReturnType<typeof createCallFeedback> | null = null;
/** The live voice handed a request to the agent and is waiting on its answer. */
let liveWorking = false;

/**
 * Typing runs for the whole time the agent is on the caller's turn, not only while a tool
 * executes: tools are often a fraction of a second, with the model thinking in between,
 * so following them played a blip of keys and then left the line silent.
 */
function syncWorking() {
  feedback?.work(
    Boolean(state) &&
      !botEndedCall &&
      (live ? liveWorking || callRunActive() : awaitingReply && !replyStream?.speech),
  );
}

/** The agent is on a request from this call; the live voice talks over it in the meantime. */
function callRunActive() {
  const run = thread?.run;
  if (!run || !RUN_ACTIVE.includes(run.status)) return false;
  return Boolean(
    thread?.messages.some((m) => m.role === "user" && m.callId === callId && m.runId === run.id),
  );
}
/** Messages already in the chat when the live call started stay out of its transcript. */
let liveBaseline = false;
/** Counting down an interim phrase heard over the reply, before it counts as cutting in. */
const interim = createInterimBargeIn(() => {
  if (state?.phase !== "speaking" || heldForCaller) return;
  // Hold the reply where it is, as a person does when someone starts to speak. The final
  // transcript decides whether it was a real turn (drop the reply) or not (carry on).
  if (!speaker.pause()) return;
  heldForCaller = true;
  set({ phase: "listening", caption: "" });
  armResume();
});

/** Resumes the held reply unless the caller keeps talking or their turn lands first. */
function armResume() {
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = setTimeout(resumeHeldReply, FALSE_INTERRUPTION_MS);
}

function clearResume() {
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = null;
}

/** A false interruption: the reply carries on from where it paused. */
function resumeHeldReply() {
  clearResume();
  if (!heldForCaller) return;
  heldForCaller = false;
  if (!state) return;
  speaker.resume();
  set({ phase: speaker.isSpeaking() ? "speaking" : "listening", heard: "" });
}

/** A real interruption: the held reply is dropped and never resumed. */
function dropHeldReply() {
  clearResume();
  if (!heldForCaller) return;
  heldForCaller = false;
  // Keep the idle this stop emits from reopening the mic over the caller's turn.
  bargedIn = true;
  speaker.stop();
}
const watchers = new Set<() => void>();

export function subscribe(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

export function getSnapshot(): CallState | null {
  return state;
}

export function useCallSession(): CallState | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function emit() {
  for (const watcher of [...watchers]) watcher();
}

function set(patch: Partial<CallState>) {
  if (!state) return;
  state = { ...state, ...patch };
  // Every turn change passes through here, so the typing follows it.
  syncWorking();
  emit();
}

export function startCall(call: {
  botId: string;
  botName: string;
  botColor?: string;
  botAvatarSet?: BotAvatarSet;
  transcribe?: boolean;
  /** The bot called and the user picked up: no ringing, and the bot speaks first. */
  answered?: { callId: string; opening: string };
}): void {
  if (leaving) return;
  // Still inside the tap that placed the call: later replies arrive with no tap behind them.
  speaker.unlock();
  endCall();
  callId = call.answered?.callId ?? newClientId();
  feedback = createCallFeedback(call.botId, (text) => spokenMemory.remember(text));
  transcribe = call.transcribe;
  spokenMemory.clear();
  interim.clear();
  micOpen = false;
  bargedIn = false;
  awaitingReply = false;
  replyStream = null;
  state = {
    botId: call.botId,
    botName: call.botName,
    botColor: call.botColor ?? "",
    botAvatarSet: call.botAvatarSet,
    connectedAt: null,
    phase: "ringing",
    muted: false,
    minimized: false,
    transcriptOpen: false,
    caption: "",
    heard: "",
    exchanges: [],
    callerSpeaking: false,
  };
  unsubSpeech = speaker.subscribe((speech) => {
    if (!state || state.phase === "ringing") return;
    feedback?.duck(speech.status !== "idle" || callerTalking);
    if (openingPending && speech.status === "idle") openingPending = false;
    // A reply held for the caller stays quiet until the transcript decides its fate.
    if (heldForCaller && speech.status === "speaking") return;
    if (speech.status === "speaking") {
      bargedIn = false;
      set({ phase: "speaking", caption: speech.caption ?? "" });
      // The mic stays open through playback so the caller can talk over the reply.
      void openMic();
    } else if (speech.status === "idle" && state.phase !== "listening" && !bargedIn) {
      set({ caption: "" });
      guardThenListen();
    }
    if (speech.error) set({ caption: speech.error });
  });
  unsubDictation = dictation.subscribe((heard) => {
    if (!state) return;
    callerTalking = heard.status === "listening" && Boolean(heard.transcript.trim());
    feedback?.duck(callerTalking || speaker.isSpeaking());
    showCallerSpeaking(callerTalking);
    if (heard.status === "listening") {
      set({ heard: pendingSecretAsk(thread) ? "" : heard.transcript });
      watchInterim(heard.transcript);
    } else interim.clear();
    if (heard.error) {
      if (heard.status === "idle") micOpen = false;
      set({ caption: heard.error });
    }
  });
  watchThread(call.botId);
  emit();
  const ringing = new AbortController();
  pickup = ringing;
  const ringingCallId = callId;
  const opening = call.answered?.opening.trim() ?? "";
  void pickUp(ringing.signal, { ring: !call.answered }).then(async () => {
    if (ringing.signal.aborted || !state || callId !== ringingCallId) return;
    pickup = null;
    if (!opening) {
      set({ phase: "listening", connectedAt: Date.now() });
      if (await goLive(call.botId, ringing.signal)) return;
      if (ringing.signal.aborted || !state || callId !== ringingCallId) return;
      void listen();
      return;
    }
    // The bot opens the call; its speech ending hands the turn to the user.
    set({
      phase: "thinking",
      connectedAt: Date.now(),
      exchanges: [{ role: "bot", text: opening }],
    });
    spokenMemory.remember(opening);
    openingPending = true;
    void speaker.speak(opening, { botId: call.botId }).catch(() => {
      if (callId !== ringingCallId) return;
      openingPending = false;
      void listen();
    });
  });
}

function showCallerSpeaking(talking: boolean) {
  if (state && state.callerSpeaking !== talking) set({ callerSpeaking: talking });
}

/** Speech RMS below this is room noise or the tail of a word. */
const VOICE_FLOOR = 0.008;
/** Speech RMS this loud or more reads as a fully open syllable. */
const VOICE_FULL = 0.16;
let lastHeardVoiceAt = 0;

/**
 * How loud the bot sounds right now, 0 to 1, read every frame by the call screen's avatar
 * and level bars. When the browser cannot meter the audio (Safari plays clips through an
 * element it cannot tap), a speaking bot gets a natural syllable rhythm instead.
 */
export function callVoiceLevel(now = performance.now()): number {
  if (!state || state.phase === "ringing") return 0;
  const raw = Math.max(speaker.level(), feedback?.level() ?? 0);
  const level = Math.min(1, Math.max(0, (raw - VOICE_FLOOR) / (VOICE_FULL - VOICE_FLOOR)));
  if (level > 0.02) lastHeardVoiceAt = now;
  if (state.phase !== "speaking" || now - lastHeardVoiceAt < 600) return level;
  // Unmeasurable speech: syllables of ~180 ms in phrases of a couple of seconds.
  const t = now / 1000;
  const syllable = Math.abs(Math.sin(t * 17.5)) * (0.55 + 0.45 * Math.sin(t * 5.3));
  const phrase = Math.sin(t * 1.9) > -0.75 ? 1 : 0.15;
  return Math.max(0, Math.min(1, syllable * phrase));
}

export function endCall(): void {
  // A caller hang-up closes the call server-side, which files the marker and the wrap-up
  // run. The bot's own end_call already did that, so only tell the server when it did not.
  if (state && !botEndedCall) {
    const { botId, connectedAt } = state;
    const closingCallId = callId;
    const epoch = sessionEpoch;
    const durationSeconds =
      connectedAt === null ? undefined : Math.max(0, Math.round((Date.now() - connectedAt) / 1000));
    const closeServerCall = async () => {
      if (epoch !== sessionEpoch) return;
      await rpc.threads.endCall({
        botId,
        callId: closingCallId,
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
      });
    };
    const closed = callSends.closeAfterSends(closingCallId, closeServerCall);
    hangUps.add(closed);
    void closed.then(() => hangUps.delete(closed));
  }
  dropCall();
}

/**
 * Moves the call onto a live voice when the bot's voice provider offers one. Resolves false
 * to keep the turn-by-turn call: no live voice here, or it could not connect.
 */
async function goLive(botId: string, signal: AbortSignal): Promise<boolean> {
  const liveCallId = callId;
  const current = () => !signal.aborted && state?.botId === botId && callId === liveCallId;
  try {
    const link = await connectRealtimeVoice({
      botId,
      callId,
      spaceId: selectedSpaceId(),
      signal,
      play: (stream) => {
        if (current()) speaker.playStream(stream);
      },
      onCallerSpeaking: (talking) => {
        if (!current()) return;
        callerTalking = talking;
        feedback?.duck(talking || liveSpeaking);
        showCallerSpeaking(talking);
      },
      onSpeaking: (speaking) => {
        if (!current()) return;
        liveSpeaking = speaking;
        feedback?.duck(speaking || callerTalking);
        // The bot said goodbye and finished saying it.
        if (!speaking && hangUpAfterReply) {
          endCall();
          return;
        }
        set({ phase: livePhase() });
      },
      onWorking: (working) => {
        if (!current()) return;
        liveWorking = working;
        syncWorking();
      },
      duck: (ducked) => speaker.duck(ducked),
      onHangUp: () => {
        if (!current() || hangUpAfterReply) return;
        // Hang up once the goodbye that follows has been spoken (onSpeaking above), or
        // shortly anyway if no goodbye comes.
        hangUpAfterReply = true;
        if (hangUpTimer) clearTimeout(hangUpTimer);
        hangUpTimer = setTimeout(endCall, LIVE_HANG_UP_FALLBACK_MS);
      },
      onClosed: () => {
        if (current()) endCall();
      },
    });
    if (!link) return false;
    if (!current()) {
      link.close();
      return true;
    }
    live = link;
    liveBaseline = false;
    link.setMuted(Boolean(state?.muted));
    reactToThread();
    return true;
  } catch (error) {
    if (!current()) return true;
    reportClientError(error, "voice.realtime");
    return false;
  }
}

function livePhase(): CallPhase {
  if (liveSpeaking) return "speaking";
  return runActive(thread) ? "thinking" : "listening";
}

/** Stops the call on this device only. */
function dropCall(): void {
  feedback?.close();
  feedback = null;
  callerTalking = false;
  liveWorking = false;
  live?.close();
  live = null;
  liveSpeaking = false;
  liveBaseline = false;
  pickup?.abort();
  pickup = null;
  openingPending = false;
  feed?.controller.abort();
  feed = null;
  hangUpAfterReply = false;
  botEndedCall = false;
  if (hangUpTimer) clearTimeout(hangUpTimer);
  hangUpTimer = null;
  if (guardTimer) clearTimeout(guardTimer);
  guardTimer = null;
  interim.clear();
  clearResume();
  heldForCaller = false;
  micOpen = false;
  bargedIn = false;
  awaitingReply = false;
  replyStream = null;
  unsubSpeech?.();
  unsubDictation?.();
  unsubSpeech = null;
  unsubDictation = null;
  dictation.stop("cancel");
  speaker.stop();
  thread = null;
  spokenMessageIds.clear();
  spokenMemory.clear();
  if (state) {
    state = null;
    emit();
  }
}

/** Set once the session changed under this page; a pending sign-out then reloads instead. */
let sessionChangedHere = false;
export function sessionChangedUnderPage(): boolean {
  return sessionChangedHere;
}

/** The session is already gone: end the call without a hang-up the old user can no longer send. */
function endCallSignedOut(): void {
  sessionEpoch += 1;
  dropCall();
}

/**
 * The session changed under this page: end the call here, then load a fresh page so nothing
 * from the old session, such as a pending call start or a queued request, survives.
 */
function reloadForNewSession(): void {
  endCallSignedOut();
  // A sign-out still waiting to send must not send it with the new session's cookie.
  sessionChangedHere = true;
  // Already leaving, for example signing out: that page load is fresh too.
  if (leaving) return;
  leaving = true;
  window.location.reload();
}

/**
 * Hangs up while the session still exists, waiting at most `SIGN_OUT_HANG_UP_MS` for pending
 * sends and hang-ups. Hang-ups still queued after that are dropped: by the time they run, the
 * cookie they send may belong to no one or to another user. The page is left right after.
 */
export async function endCallBeforeSignOut(): Promise<void> {
  leaving = true;
  endCall();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(hangUps),
    new Promise((resolve) => {
      timer = setTimeout(resolve, SIGN_OUT_HANG_UP_MS);
    }),
  ]);
  clearTimeout(timer);
  sessionEpoch += 1;
}

/** The page is being left for a new session: nothing more may be sent for the old one. */
export function isLeavingSession(): boolean {
  return leaving;
}

/** A call belongs to the signed-in user: when that user changes or signs out, the page reloads. */
export function syncCallIdentity(userId: string | null): void {
  const previous = identity;
  if (previous === userId) return;
  identity = userId;
  publishSignedInUser(userId);
  if (typeof previous === "string") reloadForNewSession();
  else if (userId !== null) watchOtherTabs();
}

/** This page signed out and leaves on its own: other tabs reload, this one does not. */
export function forgetSignedInUser(): void {
  identity = null;
  publishSignedInUser(null);
}

/**
 * Another tab signed out or confirmed another user: this tab's session lookup may stall or
 * still report the old user, so reload before anything runs with the other session's cookie.
 */
function watchOtherTabs(): void {
  if (watchingOtherTabs) return;
  watchingOtherTabs = true;
  getGlobalBroadcastChannel().subscribe((message) => {
    if (message.data?.trigger === "signout" && typeof identity === "string") reloadForNewSession();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== SIGNED_IN_USER_KEY || typeof identity !== "string") return;
    if (event.newValue !== identity) reloadForNewSession();
  });
}

function publishSignedInUser(userId: string | null): void {
  try {
    if (userId === null) localStorage.removeItem(SIGNED_IN_USER_KEY);
    else localStorage.setItem(SIGNED_IN_USER_KEY, userId);
  } catch {
    // No storage (private mode, tests): other tabs still see sign-outs from Better Auth.
  }
}

export function toggleMute(): void {
  if (!state) return;
  const muted = !state.muted;
  set({ muted });
  if (live) {
    live.setMuted(muted);
    return;
  }
  if (muted) {
    dictation.stop("cancel");
    micOpen = false;
    set({ heard: "" });
    return;
  }
  if (state.phase === "listening") void listen();
  else if (state.phase === "speaking") void openMic();
}

export function toggleTranscript(): void {
  if (!state) return;
  set({ transcriptOpen: !state.transcriptOpen });
}

export function setCallMinimized(minimized: boolean): void {
  if (!state) return;
  set({ minimized });
}

/** Live feed for the bot on the call, independent of whichever thread is on screen. */
function watchThread(botId: string) {
  const controller = new AbortController();
  const avatarSource = newLogoAvatarActivitySource();
  const feedCallId = callId;
  let requestEpoch = 0;
  let acceptedEpoch = 0;
  const isCurrent = () =>
    feed?.controller === controller &&
    !controller.signal.aborted &&
    callId === feedCallId &&
    state?.botId === botId;
  const load = async () => {
    if (!isCurrent()) return null;
    const request = ++requestEpoch;
    const next = await rpc.threads.get({ botId }, { signal: controller.signal });
    if (!isCurrent()) return null;
    if (request < acceptedEpoch) return thread;
    if (thread?.threadId === next.threadId && thread.cursor > next.cursor) return thread;
    acceptedEpoch = request;
    webLogoAvatarActivity.reconcile(next);
    return commit(next);
  };
  // The subscription stops retrying on a 401 and a stalled session lookup may never route to
  // sign-in, so the call ends on any refused request. A session that expires mid-stream arrives
  // as an error inside an HTTP 200, which the response hook never sees: recheck it here too.
  const endOnUnauthorized = (error: unknown): never => {
    if (errorStatus(error) === 401 && isCurrent()) {
      recheckSessionOnUnauthorized(401);
      endCallSignedOut();
    }
    throw error;
  };
  const loadOrEnd = () => load().catch(endOnUnauthorized);
  feed = { controller, load: loadOrEnd };
  async function* endOnUnauthorizedEvents(events: AsyncIterable<ProductEvent>) {
    try {
      yield* events;
    } catch (error) {
      endOnUnauthorized(error);
    }
  }
  void runThreadSubscription({
    signal: controller.signal,
    loadInitial: loadOrEnd,
    loadHead: () =>
      rpc.threads.head({ botId }, { signal: controller.signal }).catch(endOnUnauthorized),
    refresh: loadOrEnd,
    currentSnapshot: () => thread,
    subscribe: async (cursor, signal) => {
      return endOnUnauthorizedEvents(
        await openLogoAvatarActivityFeed(avatarSource, thread, cursor, signal, () =>
          rpc.threads.subscribe({ botId, cursor }, { signal }),
        ).catch(endOnUnauthorized),
      );
    },
    beforeEvent: (event) => webLogoAvatarActivity.apply(avatarSource, event),
    applyEvent: (event) => {
      if (isThreadSnapshotEvent(event)) commit(reduceThreadSnapshot(thread, event));
    },
    onEvent: (event) => {
      if (!isCurrent()) return;
      if (event.type === "agent.tool.called") {
        announceTool(event);
        return;
      }
      if (event.type === "thread.progress") {
        // A live call has one voice: the live model. Reading the agent's progress notes
        // aloud through a second synthesized voice sounded like two speakers taking turns.
        if (
          !live &&
          event.runId &&
          callOwnsActivity(event) &&
          event.payload.narration === true &&
          typeof event.payload.text === "string"
        ) {
          const note = event.payload.text.trim();
          if (note && note.length <= 180 && !/https?:|`|…$/.test(note))
            feedback?.progress(event.runId, note);
        }
        streamReply(event.payload);
        return;
      }
      // The bot hung up: speak the farewell it wrote and stop there — the rest of its
      // work lands in the thread as chat, which the caller is no longer listening to.
      if (event.type !== "thread.call.ended" || event.payload.callId !== callId) return;
      if (botEndedCall) return;
      feedback?.cancelThinking();
      hangUpAfterReply = true;
      botEndedCall = true;
      syncWorking();
      if (hangUpTimer) clearTimeout(hangUpTimer);
      hangUpTimer = setTimeout(endCall, CALL_FAREWELL_TIMEOUT_MS);
      // The live voice says the goodbye itself; it hangs up once it goes quiet.
      if (live) return;
      speakFarewell(event.payload);
    },
  });
}

function callOwnsActivity(event: ProductEvent) {
  if (!state?.connectedAt || botEndedCall || event.botId !== state.botId || !event.runId)
    return false;
  return live
    ? thread?.messages.some(
        (m) => m.role === "user" && m.callId === callId && m.runId === event.runId,
      )
    : awaitingReply;
}

const toolUpdates: Record<string, string> = {
  GMAIL_FETCH_EMAILS: "I’m checking your email for a match.",
  GOOGLECALENDAR_CREATE_EVENT: "I’m adding the event to your calendar.",
  GOOGLECALENDAR_FIND_EVENT: "I’m checking your calendar.",
  web_search: "I'm checking the web for that.",
  web_fetch: "I'm checking the source.",
  search_history: "I'm looking through our earlier conversations.",
  read_file: "I'm checking the file.",
  COMPOSIO_SEARCH_TOOLS: "I'm checking which connected apps can help.",
};

/** Says what the agent is doing on a slow turn. Live calls never get a second voice. */
function announceTool(event: ProductEvent) {
  if (live || !event.runId || !callOwnsActivity(event)) return;
  const update = toolUpdates[String(event.payload.action ?? event.payload.name)];
  if (typeof update === "string") feedback?.progress(event.runId, update);
}

/** The bot's own goodbye: the last thing this call says before the speaker goes idle. */
function speakFarewell(payload: Record<string, unknown>) {
  if (!state) return;
  const farewell = typeof payload.farewell === "string" ? payload.farewell.trim() : "";
  const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
  if (messageId) spokenMessageIds.add(messageId);
  // Nothing to say: hang up instead of waiting out the fallback.
  if (!farewell) {
    endCall();
    return;
  }
  awaitingReply = false;
  set({ exchanges: [...state.exchanges, { role: "bot", text: farewell }], heard: "" });
  spokenMemory.remember(farewell);
  void speaker.speak(farewell, { botId: state.botId, messageId });
}

function commit(next: ThreadSnapshot | null) {
  if (!next) return null;
  thread = next;
  if (next.run && !runActive(next)) feedback?.cancelThinking();
  reactToThread();
  return next;
}

/** The tail of playback reaches the microphone after the audio element ends. */
function guardThenListen() {
  // Dictation ran right through playback: there is no shut mic to hold closed.
  if (micOpen) {
    void listen();
    return;
  }
  if (guardTimer) clearTimeout(guardTimer);
  guardTimer = setTimeout(() => {
    guardTimer = null;
    void listen();
  }, ECHO_GUARD_MS);
}

async function listen() {
  if (!state) return;
  // The caller said goodbye: every path back to listening hangs up instead.
  if (hangUpAfterReply) {
    endCall();
    return;
  }
  // A reply still playing owns the audio session; its idle event calls back here.
  if (speaker.isSpeaking()) return;
  // A guard is already counting down the quiet gap; it calls back here when it ends.
  if (guardTimer) return;
  set({ phase: "listening", heard: "" });
  speaker.stop();
  if (state.muted || pendingSecretAsk(thread)) {
    dictation.stop("cancel");
    micOpen = false;
    return;
  }
  await openMic();
}

/** Starts dictation unless it is already running, muted, or waiting on a typed secret. */
async function openMic() {
  if (!state || micOpen || state.muted || pendingSecretAsk(thread)) return;
  micOpen = true;
  try {
    await dictation.listen({
      mode: "endpoint",
      endpointMs: callEndpointMs,
      transcribe,
      onFinal: (text) => void handleTranscript(text),
    });
  } catch (error) {
    micOpen = false;
    reportClientError(error, "voice.microphone");
    set({ caption: errorText(error, t`Microphone failed`) });
  }
}

async function handleTranscript(text: string) {
  if (!state) return;
  // Dictation stopped itself to deliver this final.
  micOpen = false;
  if (!text.trim()) {
    if (heldForCaller) {
      resumeHeldReply();
      void openMic();
      return;
    }
    void listen();
    return;
  }
  if (heldForCaller) {
    // Words over the reply that are not a turn (an echo, "mm-hm"): carry on talking.
    if (!isCallBargeIn(text) || spokenMemory.isEcho(text)) {
      set({ heard: "" });
      resumeHeldReply();
      void openMic();
      return;
    }
    dropHeldReply();
    set({ phase: "thinking", caption: "" });
  } else if (state.phase === "speaking") {
    if (!isCallBargeIn(text)) {
      set({ heard: "" });
      void openMic();
      return;
    }
    // The caller talked over the reply: cut the audio, and never resume that message.
    bargedIn = true;
    speaker.stop();
    set({ phase: "thinking", caption: "" });
  }
  dictation.stop("submit");
  // The microphone caught the reply, not the caller: drop it and keep listening.
  if (spokenMemory.isEcho(text)) {
    set({ heard: "" });
    void listen();
    return;
  }
  if (pendingSecretAsk(thread)) {
    set({ heard: "", caption: t`Hang up, then enter the code on screen.` });
    return;
  }
  const { botId, exchanges } = state;
  const askId = latestAskId(thread);
  const askMessage = thread?.messages.find((message) => message.id === askId);
  // Captured now: a call started while this is in flight must not re-attach the new feed
  // or commit this turn onto it. The same bot can be called again, so the bot id is not enough.
  const callFeed = feed;
  const turnCallId = callId;
  const closing = isFarewell(text);
  awaitingReply = true;
  callerTalking = false;
  feedback?.duck(false);
  if (!closing) {
    // Said only if the reply is slow to start, and varied, as a person would.
    const cue = feedback?.think();
    if (cue) spokenMemory.remember(cue);
  }
  replyStream = null;
  set({ heard: text, phase: "thinking", exchanges: [...exchanges, { role: "user", text }] });
  if (closing) {
    hangUpAfterReply = true;
    // A second goodbye replaces this timer. Clear the previous one or it can
    // end the next call after this one has already hung up.
    if (hangUpTimer) clearTimeout(hangUpTimer);
    hangUpTimer = setTimeout(endCall, CALL_FAREWELL_TIMEOUT_MS);
  }
  let releasePendingSend: () => void = () => undefined;
  try {
    const clientNonce = callClientNonce(turnCallId);
    const sendRequest = askMessage
      ? rpc.threads.answer({
          botId,
          runId: askMessage.runId ?? "",
          messageId: askMessage.id,
          answer: spokenDecision(text) ?? text,
          clientNonce,
        })
      : runActive(thread)
        ? rpc.threads.followUp({ botId, text, clientNonce })
        : rpc.threads.send({ botId, clientNonce, text });
    releasePendingSend = callSends.track(turnCallId, sendRequest);
    await sendRequest;
  } catch (error) {
    if (!state || state.botId !== botId || callId !== turnCallId) return;
    awaitingReply = false;
    feedback?.cancelThinking();
    set({ caption: errorText(error, t`Could not send that`) });
    void listen();
    return;
  } finally {
    releasePendingSend();
  }
  if (!state || state.botId !== botId || callId !== turnCallId) return;
  try {
    await callFeed?.load();
  } catch (error) {
    if (!state || state.botId !== botId || callId !== turnCallId) return;
    awaitingReply = false;
    feedback?.cancelThinking();
    set({ caption: errorText(error, t`Could not send that`) });
    void listen();
  }
}

/**
 * Interim results are the only signal that arrives while the caller is still talking.
 * A qualifying phrase that stands for INTERIM_BARGE_IN_MS stops the audio at once; the
 * dictation session keeps running, so its silence window finishes the utterance and
 * handleTranscript sends it as the next turn.
 */
function watchInterim(text: string) {
  // The caller is still talking over a held reply: keep it held until they finish.
  if (heldForCaller) {
    if (text.trim()) armResume();
    return;
  }
  if (state?.phase !== "speaking") return;
  interim.hear(text);
}

/**
 * Speaks the reply to the caller's turn as the bot writes it: each finished sentence is
 * synthesized at once, so the caller hears the start of the answer while the rest streams.
 * Status lines and narration the run withdraws are never spoken.
 */
function streamReply(payload: Record<string, unknown>) {
  if (live) return;
  if (!state || state.phase === "ringing" || !awaitingReply || openingPending || botEndedCall)
    return;
  if (payload.activity === true) return;
  if (payload.reset === true) {
    replyStream?.text.reset();
    if (replyStream) replyStream.raw = "";
    return;
  }
  if (typeof payload.delta !== "string" && typeof payload.text !== "string") return;
  // Whole sentences only: speaking a first clause, then pausing while the rest is written,
  // sounded like the bot starting, stopping and starting over.
  replyStream ??= { raw: "", text: createUtteranceStream(), speech: null };
  replyStream.raw = progressMessageText(payload, replyStream.raw);
  const ready = replyStream.text.update(replyStream.raw);
  if (!ready.length) return;
  feedback?.cancelThinking();
  replyStream.speech ??= speaker.stream({ botId: state.botId });
  syncWorking();
  sayStreamed(replyStream.speech, ready);
}

function sayStreamed(speech: SpeechStream, utterances: string[]) {
  for (const utterance of utterances) spokenMemory.remember(utterance);
  speech.push(...utterances);
}

/**
 * Speak the bot’s reply when it is ready. Tool activity has its own quieter audio channel.
 */
function reactToThread() {
  if (live) {
    followLiveThread();
    return;
  }
  // Nothing is spoken before the call picks up, or over the bot's opening.
  if (!state || state.phase === "ringing" || openingPending) return;
  // The bot already said goodbye: neither its marker nor the work it files after it is spoken.
  if (botEndedCall) return;
  if (pendingSecretAsk(thread)) {
    dictation.stop("cancel");
    micOpen = false;
    set({ heard: "" });
  }
  // A turn sent back to listening mid-flight must not drop the reply it is waiting for.
  if (state.phase === "listening" && !awaitingReply) return;
  const { botId } = state;
  const messages = thread?.messages ?? [];
  const lastBot = [...messages].reverse().find((message) => message.role === "bot");
  if (lastBot && !spokenMessageIds.has(lastBot.id) && replyFinished(lastBot)) {
    const text = speechFromBlocks(lastBot.blocks);
    const ask = lastBot.blocks.find((block) => block.kind === "ask" && block.status !== "answered");
    const secretAsk = ask && isSecretAskBlock(ask);
    if (text) {
      // Never spoken again, interrupted or not.
      spokenMessageIds.add(lastBot.id);
      awaitingReply = false;
      feedback?.cancelThinking();
      set({ exchanges: [...state.exchanges, { role: "bot", text }], heard: "" });
      const hint = secretAsk
        ? t`Hang up first, then enter the code on screen.`
        : ask
          ? t`Say yes or no, or answer in a sentence.`
          : undefined;
      const streamed = replyStream;
      replyStream = null;
      // Its first sentences are already playing: say the rest, then let the reply end.
      if (streamed?.speech && speaker.isSpeaking()) {
        sayStreamed(streamed.speech, [...streamed.text.finish(text), ...(hint ? [hint] : [])]);
        streamed.speech.end();
        return;
      }
      spokenMemory.remember(text);
      void speaker.speak(hint ? `${text}. ${hint}` : text, { botId, messageId: lastBot.id });
      return;
    }
    if (!runActive(thread)) {
      spokenMessageIds.add(lastBot.id);
      awaitingReply = false;
      void listen();
    }
  }
}

/** A live call speaks for itself: the chat only feeds its transcript and phase. */
function followLiveThread() {
  if (!state || !thread) return;
  const messages = thread.messages;
  if (!liveBaseline) {
    for (const message of messages) spokenMessageIds.add(message.id);
    liveBaseline = true;
  }
  const added: CallExchange[] = [];
  for (const message of messages) {
    if (spokenMessageIds.has(message.id)) continue;
    if (message.role !== "user" && message.role !== "bot") continue;
    if (message.role === "bot" && !replyFinished(message)) continue;
    spokenMessageIds.add(message.id);
    const text = speechFromBlocks(message.blocks);
    if (text) added.push({ role: message.role, text });
  }
  set({
    phase: livePhase(),
    ...(added.length ? { exchanges: [...state.exchanges, ...added] } : {}),
  });
}

/**
 * A reply is only whole once its own run stopped. Speaking a message the run is
 * still streaming clips it, and later updates of the same id never get a turn.
 */
function replyFinished(message: ThreadMessage) {
  const run = thread?.run;
  if (!run) return true;
  if (message.runId && message.runId !== run.id) return true;
  return !RUN_ACTIVE.includes(run.status);
}

function runActive(snapshot: ThreadSnapshot | null) {
  return Boolean(snapshot?.run && RUN_ACTIVE.includes(snapshot.run.status));
}

function pendingSecretAsk(snapshot: ThreadSnapshot | null) {
  const askId = latestAskId(snapshot);
  const askMessage = snapshot?.messages.find((message) => message.id === askId);
  return Boolean(
    askMessage?.blocks.some(
      (block) => block.kind === "ask" && isSecretAskBlock(block) && block.status !== "answered",
    ),
  );
}

function latestAskId(snapshot: ThreadSnapshot | null): string | null {
  if (snapshot?.run?.status !== "waiting_input") return null;
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const message = snapshot.messages[index];
    if (message?.runId !== snapshot.run.id) continue;
    if (message.blocks.some((block) => block.kind === "ask" && block.status !== "answered")) {
      return message.id;
    }
  }
  return null;
}
