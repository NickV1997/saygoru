/**
 * Conversational turn-taking for turn-by-turn calls, after the methods open-source voice
 * agents use (Pipecat's Smart Turn, LiveKit's endpointing delays and false-interruption
 * recovery). It works on transcript text alone, so it runs with any speech provider,
 * hosted or local; an audio turn model can replace `callEndpointMs` without touching callers.
 */

/** Shortest quiet gap that ends a turn: the words already read as a finished thought. */
export const CALL_ENDPOINT_MIN_MS = 500;
/** Quiet gap for a turn with no strong signal either way. */
export const CALL_ENDPOINT_DEFAULT_MS = 750;
/** Quiet gap for a turn that trails off mid-thought: "so I was thinking about, um". */
export const CALL_ENDPOINT_MAX_MS = 1_700;

/**
 * How long a reply stays paused after the caller seems to cut in before it resumes as if
 * nothing happened: a cough, a laugh or a word to someone else is not a new turn.
 */
export const FALSE_INTERRUPTION_MS = 1_800;

/** Words a sentence does not end on: the caller is still building the thought. */
const TRAILING_WORDS = new Set([
  "and",
  "or",
  "but",
  "so",
  "because",
  "cause",
  "if",
  "then",
  "that",
  "which",
  "who",
  "when",
  "where",
  "while",
  "with",
  "without",
  "to",
  "for",
  "of",
  "in",
  "on",
  "at",
  "from",
  "about",
  "like",
  "the",
  "a",
  "an",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "this",
  "these",
  "those",
  "is",
  "are",
  "was",
  "were",
  "be",
  "can",
  "could",
  "would",
  "should",
  "will",
  "i",
  "we",
  "you",
  "they",
  "um",
  "uh",
  "er",
  "erm",
  "hmm",
  "also",
  "maybe",
  "actually",
  "basically",
  "just",
  "really",
  "plus",
  "than",
  "as",
  "into",
  "onto",
  "by",
]);

/** Openings of a question or request that is complete once it has a few words. */
const QUESTION_START =
  /^(what|whats|what's|who|whos|who's|when|where|why|how|which|is|are|can|could|would|will|do|does|did|should|have|has)\b/;

/** Short replies that are a whole turn on their own. */
const COMPLETE_SHORT = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "no",
  "nope",
  "sure",
  "okay",
  "ok",
  "thanks",
  "thank you",
  "thanks so much",
  "perfect",
  "great",
  "sounds good",
  "go ahead",
  "do it",
  "please",
  "not yet",
  "never mind",
  "nevermind",
  "hello",
  "hi",
  "hey",
]);

/**
 * Listener noises a person makes while the other one talks. They mean "go on", never
 * "stop": a reply must not be cut or paused for them.
 */
const BACKCHANNELS = new Set([
  "mm",
  "mhm",
  "mm hm",
  "mm hmm",
  "mmhmm",
  "uh huh",
  "uh-huh",
  "yeah",
  "yeah yeah",
  "yes",
  "yep",
  "right",
  "right right",
  "okay",
  "ok",
  "okay okay",
  "oh okay",
  "oh",
  "oh wow",
  "wow",
  "i see",
  "got it",
  "sure",
  "cool",
  "nice",
  "ah",
  "aha",
  "hmm",
  "huh",
  "true",
  "exactly",
  "totally",
  "yeah totally",
  "makes sense",
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** A listener noise like "mm-hm" or "yeah, right": the caller wants the reply to go on. */
export function isBackchannel(text: string): boolean {
  const said = words(text).join(" ").replace(/-/g, " ");
  if (!said) return false;
  return BACKCHANNELS.has(said);
}

/**
 * How long a quiet gap must last before the caller's turn ends, judged from what they have
 * said so far. Finished thoughts get a quick reply; trailing ones get room to continue.
 */
export function callEndpointMs(transcript: string): number {
  const raw = transcript.trim();
  if (!raw) return CALL_ENDPOINT_DEFAULT_MS;
  const said = words(raw);
  const last = said.at(-1) ?? "";
  const phrase = said.join(" ");
  if (COMPLETE_SHORT.has(phrase)) return CALL_ENDPOINT_MIN_MS;
  // Mid-thought: a joining word, an article, a filler, or a clause left hanging.
  if (TRAILING_WORDS.has(last) || /[,;:—-]$/.test(raw) || /\.\.\.$|…$/.test(raw)) {
    return CALL_ENDPOINT_MAX_MS;
  }
  // Recognisers that punctuate mark finished sentences for us.
  if (/[.!?]["')\]]*$/.test(raw)) return CALL_ENDPOINT_MIN_MS;
  // A question of a few words is usually whole even without a question mark.
  if (QUESTION_START.test(phrase) && said.length >= 4) return CALL_ENDPOINT_MIN_MS + 100;
  // One or two words that are not a whole reply are probably a start.
  if (said.length <= 2) return CALL_ENDPOINT_MAX_MS - 400;
  return CALL_ENDPOINT_DEFAULT_MS;
}

/**
 * What a person says while they look something up. Short and varied, so a slow turn never
 * sounds like a recording, and spoken only when the answer is actually slow.
 */
export const CALL_ACKNOWLEDGEMENTS = [
  "Mm, okay.",
  "Sure, one sec.",
  "Okay, let me see.",
  "Hmm, let me check.",
  "Got it, give me a moment.",
  "Alright, one moment.",
] as const;

/** Picks an acknowledgement that differs from the last one said on this call. */
export function pickAcknowledgement(previous?: string, random: () => number = Math.random): string {
  const options = CALL_ACKNOWLEDGEMENTS.filter((ack) => ack !== previous);
  return options[Math.floor(random() * options.length)] ?? CALL_ACKNOWLEDGEMENTS[0];
}
