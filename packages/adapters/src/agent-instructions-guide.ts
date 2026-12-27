/**
 * How an agent's own system prompt should be written, wherever one is written for it: by the
 * wizard, by a bot creating or editing another bot, or by a bot editing itself. Every agent
 * already gets the platform's guidance on tools, apps, memory, safety and formatting, so a
 * long prompt mostly repeats that, costs tokens on every turn and blurs what matters.
 */
export const AGENT_INSTRUCTIONS_GUIDE =
  "Keep it short and specific: about 80 to 200 words in plain sentences. Say who the agent is and what its job is, how it should work and sound, the user's standing preferences, and what it must confirm with the user before acting. Leave out what every agent already gets: how to use tools and apps, memory, safety, formatting and general good behavior. No filler or generic advice: every line should change what the agent does.";

/** The same rule, short enough for a tool's field description, which every turn carries. */
export const AGENT_INSTRUCTIONS_BRIEF =
  "Keep it short (about 80-200 words): role, job, manner, standing preferences, what to confirm. Omit what every agent already gets (tool use, memory, safety, formatting).";
