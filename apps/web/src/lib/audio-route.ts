/**
 * Where a phone plays sound. Once a page has used the microphone, iOS Safari treats the
 * audio session as a phone call and sends everything to the earpiece, quietly, even after
 * the mic is closed. Saying which moment it is puts speech back on the loudspeaker.
 * `navigator.audioSession` exists in Safari 16.4+; elsewhere this does nothing.
 */
type AudioSessionType = "auto" | "playback" | "play-and-record" | "transient" | "ambient";

interface AudioSessionHost {
  audioSession?: { type: AudioSessionType };
}

function setSession(type: AudioSessionType) {
  const session = (navigator as Navigator & AudioSessionHost).audioSession;
  if (!session || session.type === type) return;
  try {
    session.type = type;
  } catch {
    // An older engine that rejects the value keeps its own routing.
  }
}

/** Agents are talking and the mic is shut: play out loud. */
export function routeToLoudspeaker(): void {
  setSession("playback");
}

/** About to listen: the session must allow recording. */
export function routeForListening(): void {
  setSession("play-and-record");
}

/** Hand routing back to the browser. */
export function resetAudioRoute(): void {
  setSession("auto");
}
