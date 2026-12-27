/**
 * Tags a spoken line for a group conversation. On a call nobody says "at everyone": they say
 * "how is everyone doing" or "what does cyber security think", and the transcriber may hear
 * "cuber security". This finds who was meant and writes the line as if it had been typed
 * with mentions, so the group wakes the right agents and the chat shows the tags.
 */

import { hasMentionToken } from "./group-mentions.js";

export interface SpokenMember {
  id: string;
  name: string;
}

export interface SpokenMentions {
  /** The line with `@everyone` / `@Name` written in. */
  text: string;
  /** Members to wake, in the order they were named; every member for everyone. */
  botIds: string[];
  everyone: boolean;
}

/** Words that address the whole room. Each is written over with `@everyone`. */
const EVERYONE_WORDS =
  /(?<![\p{L}\p{N}@_-])(everyone|everybody|every one|every body)(?![\p{L}\p{N}_-])/iu;
/** Phrases that also mean the whole room, but read oddly rewritten: the tag goes in front. */
const EVERYONE_PHRASES =
  /(?<![\p{L}\p{N}_-])(all of you|you all|y'?all|you guys|hey guys|guys|the team|team|folks|both of you|all of us|anyone|anybody)(?![\p{L}\p{N}_-])/iu;

interface Token {
  key: string;
  start: number;
  end: number;
}

function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/'/g, "");
}

function tokens(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}']+/gu)].map((match) => ({
    key: fold(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function distance(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** How many letters a transcriber may get wrong before a name stops being that name. */
function slack(length: number): number {
  if (length <= 3) return 0;
  if (length <= 6) return 1;
  if (length <= 10) return 2;
  return 3;
}

interface Match {
  member: SpokenMember;
  start: number;
  end: number;
  cost: number;
}

function findName(words: Token[], member: SpokenMember, text: string): Match[] {
  const key = fold(member.name).replace(/[^\p{L}\p{N}]+/gu, "");
  if (!key) return [];
  const span = member.name.trim().split(/\s+/).length;
  const allowed = slack(key.length);
  const found: Match[] = [];
  // "cybersecurity" for "Cyber Security", or "chat gpt" for "ChatGPT": one word more or less.
  for (let size = Math.max(1, span - 1); size <= span + 1; size += 1) {
    for (let start = 0; start + size <= words.length; start += 1) {
      const window = words.slice(start, start + size);
      const heard = window.map((word) => word.key).join("");
      if (Math.abs(heard.length - key.length) > allowed) continue;
      const cost = distance(heard, key);
      if (cost > allowed) continue;
      const first = window[0]!;
      // Already tagged by hand.
      if (text[first.start - 1] === "@") continue;
      found.push({ member, start: first.start, end: window[window.length - 1]!.end, cost });
    }
  }
  return found;
}

export function addSpokenMentions(
  spoken: string,
  members: readonly SpokenMember[],
  /** Who answers a line that names nobody: an agent id, "everyone", or nobody. */
  fallback?: string | "everyone",
): SpokenMentions {
  let text = spoken.trim();
  const words = tokens(text);
  // Best matches first; a closer or longer match claims its words before a looser one.
  const candidates = members
    .flatMap((member) => findName(words, member, text))
    .sort((a, b) => a.cost - b.cost || b.end - b.start - (a.end - a.start));
  const chosen: Match[] = [];
  for (const match of candidates) {
    if (chosen.some((other) => other.member.id === match.member.id)) continue;
    if (chosen.some((other) => match.start < other.end && other.start < match.end)) continue;
    chosen.push(match);
  }
  // Write the tags from the end, so earlier offsets stay valid.
  for (const match of [...chosen].sort((a, b) => b.start - a.start)) {
    text = `${text.slice(0, match.start)}@${match.member.name}${text.slice(match.end)}`;
  }
  const named = [...chosen].sort((a, b) => a.start - b.start).map((match) => match.member.id);
  for (const member of members) {
    if (!named.includes(member.id) && hasMentionToken(spoken, member.name)) named.push(member.id);
  }

  let everyone = /(?<![\p{L}\p{N}_-])@everyone(?![\p{L}\p{N}_-])/iu.test(text);
  if (!everyone && EVERYONE_WORDS.test(text)) {
    text = text.replace(EVERYONE_WORDS, "@everyone");
    everyone = true;
  } else if (!everyone && !named.length && EVERYONE_PHRASES.test(text)) {
    text = `@everyone ${text}`;
    everyone = true;
  }
  if (!everyone && !named.length && fallback === "everyone") {
    text = `@everyone ${text}`;
    everyone = true;
  }
  if (everyone) return { text, botIds: members.map((member) => member.id), everyone };
  if (named.length) return { text, botIds: named, everyone };
  const fallbackMember = members.find((member) => member.id === fallback);
  return { text, botIds: fallbackMember ? [fallbackMember.id] : [], everyone };
}
