import { t } from "@lingui/core/macro";
import type {
  BotAvatarSet,
  Group,
  ProductEvent,
  ThreadMessage,
  ThreadSnapshot,
} from "@saygoru/contracts";
import {
  addSpokenMentions,
  callClientNonce,
  callEndpointMs,
  newClientId,
  runThreadSubscription,
  speechFromBlocks,
} from "@saygoru/core";
import { useSyncExternalStore } from "react";
import { resetAudioRoute, routeForListening, routeToLoudspeaker } from "./audio-route.js";
import { dictation } from "./dictation.js";
import { reportClientError } from "./monitoring";
import { rpc } from "./rpc.js";
import { isThreadSnapshotEvent, reduceThreadSnapshot } from "./thread-events.js";
import { speaker } from "./tts.js";
import { errorText } from "./user-error";

/**
 * A team meeting: the user talks out loud to several agents at once. What the user says is
 * transcribed, tagged the way a typed group message would be ("how is everyone" wakes
 * everyone, "what does cyber security think" wakes Cyber Security), and sent to the team's
 * group chat as call turns, so the agents answer briefly. Each answer is read aloud in its
 * agent's own voice, one at a time, and the whole meeting stays in the chat afterwards.
 *
 * The microphone is closed while an agent talks, so the room never hears itself.
 */

export interface MeetingMember {
  id: string;
  name: string;
  color: string;
  avatarSet?: BotAvatarSet;
}

/** The parts of an agent a meeting needs. */
export function meetingMember(bot: {
  id: string;
  name: string;
  color: string;
  avatarSet?: BotAvatarSet;
}): MeetingMember {
  return { id: bot.id, name: bot.name, color: bot.color, avatarSet: bot.avatarSet };
}

export interface MeetingLine {
  id: string;
  /** "you", or the agent who said it. */
  speaker: string;
  text: string;
}

export interface MeetingState {
  members: MeetingMember[];
  groupId: string | null;
  startedAt: number;
  /** Agents that have woken up and joined; the rest are still dozing. */
  awake: string[];
  listening: boolean;
  muted: boolean;
  /** What the user is saying right now, before it is final. */
  heard: string;
  speakingId: string | null;
  thinkingIds: string[];
  lines: MeetingLine[];
  error: string;
}

export const MEETING_GROUP_NAME = "Team meeting";
const RUN_ACTIVE = new Set(["queued", "leased", "running"]);
/** Agents join one after another, as people do. */
const JOIN_STAGGER_MS = 380;
/** Quiet after an agent stops talking before the microphone opens again. */
const ECHO_GUARD_MS = 350;
const MAX_LINES = 40;

let state: MeetingState | null = null;
const watchers = new Set<() => void>();
let target: { groupId: string } | { botId: string } | null = null;
let meetingId = "";
let controller: AbortController | null = null;
let snapshot: ThreadSnapshot | null = null;
/** Messages at or before this seq were there before the meeting started. */
let startSeq = -1;
const spoken = new Set<string>();
const queue: Array<{ id: string; botId: string; text: string }> = [];
let playing = false;
/** Bumped by a skip or the end of the meeting: a voice still playing stops speaking. */
let playEpoch = 0;
let micOpen = false;
let firstTurn = true;
let lastSpeaker: string | null = null;
let transcribe: boolean | undefined;
const timers = new Set<ReturnType<typeof setTimeout>>();
let unsubDictation: (() => void) | null = null;

function set(patch: Partial<MeetingState>) {
  if (!state) return;
  state = { ...state, ...patch };
  for (const watcher of [...watchers]) watcher();
}

function later(fn: () => void, ms: number) {
  const timer = setTimeout(() => {
    timers.delete(timer);
    fn();
  }, ms);
  timers.add(timer);
}

function addLine(line: MeetingLine) {
  if (!state || state.lines.some((item) => item.id === line.id)) return;
  set({ lines: [...state.lines, line].slice(-MAX_LINES) });
}

export function useTeamMeeting(): MeetingState | null {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => state,
    () => null,
  );
}

/** Lets the meeting make sound; call it straight from the click, before anything awaits. */
export function primeMeetingAudio(): void {
  speaker.unlock();
}

/** The current meeting, read outside React (tests). */
export function getMeetingForTest(): MeetingState | null {
  return state;
}

export function meetingActive(): boolean {
  return state !== null;
}

/**
 * Finds or shapes the team's meeting group so it holds exactly these agents. One agent
 * meets in its own chat, since a group needs two.
 */
export async function prepareMeeting(
  members: readonly MeetingMember[],
  groups: readonly Group[],
): Promise<{ groupId: string | null; group?: Group }> {
  if (members.length < 2) return { groupId: null };
  const ids = members.map((member) => member.id);
  const existing = groups.find((group) => group.name === MEETING_GROUP_NAME && !group.archivedAt);
  if (!existing) {
    const group = await rpc.groups.create({ name: MEETING_GROUP_NAME, botIds: ids });
    return { groupId: group.id, group };
  }
  const current = existing.members.map((member) => member.botId);
  const same = current.length === ids.length && ids.every((id) => current.includes(id));
  if (same) return { groupId: existing.id };
  const group = await rpc.groups.update({
    groupId: existing.id,
    botIds: ids,
    expectedBotIds: current,
  });
  return { groupId: group.id, group };
}

export function startMeeting(options: {
  members: MeetingMember[];
  groupId: string | null;
  transcribe?: boolean;
}): void {
  if (state) endMeeting();
  const only = options.members[0];
  if (!only) return;
  target = options.groupId ? { groupId: options.groupId } : { botId: only.id };
  meetingId = newClientId().replace(/:/g, "");
  transcribe = options.transcribe;
  firstTurn = true;
  lastSpeaker = null;
  startSeq = -1;
  spoken.clear();
  queue.length = 0;
  controller = new AbortController();
  state = {
    members: options.members,
    groupId: options.groupId,
    startedAt: Date.now(),
    awake: [],
    listening: false,
    muted: false,
    heard: "",
    speakingId: null,
    thinkingIds: [],
    lines: [],
    error: "",
  };
  for (const watcher of [...watchers]) watcher();
  // Sound must be allowed while the click that started the meeting is still on the stack.
  speaker.unlock();
  unsubDictation = dictation.subscribe((snap) => {
    if (!state) return;
    const heard = snap.status === "listening" ? snap.transcript : state.heard;
    if (heard !== state.heard) set({ heard });
    if (snap.error) set({ error: snap.error });
  });
  // Everyone wakes up and joins, one by one; the microphone opens once they are all in.
  options.members.forEach((member, index) => {
    later(
      () => state && set({ awake: [...state.awake, member.id] }),
      500 + index * JOIN_STAGGER_MS,
    );
  });
  later(() => void openMic(), 600 + options.members.length * JOIN_STAGGER_MS);
  void watchThread(controller.signal);
}

export function endMeeting(): void {
  if (!state) return;
  controller?.abort();
  controller = null;
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  playEpoch += 1;
  playing = false;
  queue.length = 0;
  unsubDictation?.();
  unsubDictation = null;
  if (micOpen) dictation.stop("cancel");
  micOpen = false;
  speaker.stop();
  resetAudioRoute();
  target = null;
  snapshot = null;
  state = null;
  for (const watcher of [...watchers]) watcher();
}

export function setMeetingMuted(muted: boolean): void {
  if (!state) return;
  set({ muted });
  if (muted) {
    if (micOpen) dictation.stop("cancel");
    micOpen = false;
    set({ listening: false, heard: "" });
  } else if (!playing) {
    void openMic();
  }
}

/** Cuts off whoever is talking and drops the rest of the queue, so the user can speak. */
export function skipSpeaking(): void {
  if (!state) return;
  playEpoch += 1;
  queue.length = 0;
  playing = false;
  speaker.stop();
  set({ speakingId: null });
  void openMic();
}

async function openMic() {
  if (!state || micOpen || state.muted || playing) return;
  micOpen = true;
  routeForListening();
  set({ listening: true, heard: "", error: "" });
  try {
    await dictation.listen({
      mode: "endpoint",
      endpointMs: callEndpointMs,
      transcribe,
      onFinal: (text) => void heardLine(text),
    });
  } catch (error) {
    micOpen = false;
    reportClientError(error, "meeting.microphone");
    set({ listening: false, error: errorText(error, t`Microphone failed`) });
  }
}

async function heardLine(text: string) {
  micOpen = false;
  if (!state || !target) return;
  set({ listening: false, heard: "" });
  const spokenText = text.trim();
  if (!spokenText) {
    void openMic();
    return;
  }
  // The first thing said greets the whole room; after that a line that names nobody goes
  // to whoever spoke last, as it would across a table.
  const tagged = addSpokenMentions(
    spokenText,
    state.members,
    firstTurn ? "everyone" : (lastSpeaker ?? "everyone"),
  );
  firstTurn = false;
  const lineId = `you:${newClientId()}`;
  addLine({ id: lineId, speaker: "you", text: tagged.text });
  set({ thinkingIds: [...new Set([...state.thinkingIds, ...tagged.botIds])] });
  try {
    await rpc.threads.send({
      ...target,
      text: tagged.text,
      clientNonce: callClientNonce(meetingId),
      ...("groupId" in target
        ? { mentions: tagged.botIds.map((id) => ({ kind: "bot" as const, id })) }
        : {}),
    });
  } catch (error) {
    reportClientError(error, "meeting.send");
    set({ error: errorText(error, t`Could not send that`), thinkingIds: [] });
  }
  void openMic();
}

async function watchThread(signal: AbortSignal) {
  const current = target;
  if (!current) return;
  const load = async () => {
    const next = await rpc.threads.get(current, { signal });
    if (signal.aborted) return null;
    if (startSeq < 0)
      startSeq = next.messages.reduce((max, message) => Math.max(max, message.seq), 0);
    commit(next);
    return next;
  };
  await runThreadSubscription({
    signal,
    loadInitial: load,
    loadHead: () => rpc.threads.head(current, { signal }),
    refresh: load,
    currentSnapshot: () => snapshot,
    subscribe: async (cursor, abort) =>
      rpc.threads.subscribe({ ...current, cursor }, { signal: abort }),
    applyEvent: (event: ProductEvent) => {
      if (!isThreadSnapshotEvent(event)) return;
      const next = reduceThreadSnapshot(snapshot, event);
      if (next) commit(next);
    },
    onEvent: () => undefined,
  }).catch((error: unknown) => {
    if (signal.aborted) return;
    reportClientError(error, "meeting.thread");
    set({ error: t`Lost the connection to the meeting` });
  });
}

function activeRunIds(next: ThreadSnapshot): Set<string> {
  const runs = next.activeRuns ?? (next.run ? [next.run] : []);
  return new Set(runs.filter((run) => RUN_ACTIVE.has(run.status)).map((run) => run.id));
}

function commit(next: ThreadSnapshot) {
  snapshot = next;
  if (!state) return;
  const active = activeRunIds(next);
  const runs = next.activeRuns ?? (next.run ? [next.run] : []);
  const working = runs.filter((run) => active.has(run.id)).map((run) => run.botId);
  for (const message of next.messages) {
    if (message.seq <= startSeq || spoken.has(message.id)) continue;
    if (!speakable(message, active)) continue;
    spoken.add(message.id);
    const text = speechFromBlocks(message.blocks).trim();
    if (!text || !message.botId) continue;
    addLine({ id: message.id, speaker: message.botId, text });
    queue.push({ id: message.id, botId: message.botId, text });
  }
  // Still thinking: asked and not yet answered, or a run that is still going.
  const answered = new Set(queue.map((item) => item.botId));
  const thinking = state.thinkingIds.filter((id) => working.includes(id) || !answered.has(id));
  set({ thinkingIds: [...new Set([...thinking.filter((id) => !answered.has(id)), ...working])] });
  void playQueue();
}

function speakable(message: ThreadMessage, active: Set<string>): boolean {
  if (message.role !== "bot") return false;
  if (message.id.startsWith("progress:") || message.id.startsWith("subagent:")) return false;
  return !message.runId || !active.has(message.runId);
}

async function playQueue() {
  if (playing || !state) return;
  const epoch = playEpoch;
  playing = true;
  if (micOpen) {
    dictation.stop("cancel");
    micOpen = false;
    set({ listening: false, heard: "" });
  }
  // The mic is shut now: speech goes to the loudspeaker, not the earpiece.
  routeToLoudspeaker();
  while (queue.length && state && epoch === playEpoch) {
    const next = queue.shift()!;
    set({ speakingId: next.botId });
    lastSpeaker = next.botId;
    await speaker
      .speak(next.text, { botId: next.botId, messageId: next.id })
      .catch(() => undefined);
  }
  if (epoch !== playEpoch) return;
  playing = false;
  set({ speakingId: null });
  later(() => void openMic(), ECHO_GUARD_MS);
}

/** How loud the agent talking right now sounds, 0 to 1, for the talking mouth. */
export function meetingVoiceLevel(now = performance.now()): number {
  if (!state?.speakingId) return 0;
  const raw = speaker.level();
  if (raw > 0.01) return Math.min(1, raw / 0.16);
  // Unmeasurable audio (Safari): a natural syllable rhythm.
  const t = now / 1000;
  return Math.max(0, Math.abs(Math.sin(t * 17.5)) * (0.55 + 0.45 * Math.sin(t * 5.3)));
}
