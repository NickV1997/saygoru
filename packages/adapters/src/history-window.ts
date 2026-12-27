import { estimateTextTokens } from "./context-selection.js";

/**
 * How much recent chat a turn carries verbatim, in estimated tokens. Enough to stay coherent
 * in a conversation; anything older is one search_history call away. Filling the model's
 * whole context window instead made every turn re-read a novel: slow on local models and
 * a waste of a subscription's limits.
 */
export const RECENT_HISTORY_TOKENS = 8_000;
/** The window only ever starts on a message whose seq is a multiple of this. */
export const HISTORY_WINDOW_STEP = 16;
/** The latest exchanges always stay, however long they are; the runtime shortens them. */
export const MIN_RECENT_MESSAGES = 6;

export const EARLIER_HISTORY_NOTE =
  "[Earlier messages in this chat are not shown here. Use search_history and read_history if you need something from them.]";

/**
 * The recent part of a thread's history that fits the budget. The window does not slide one
 * message at a time: it starts on fixed boundaries and jumps forward a step only once it no
 * longer fits. Between jumps the start of the history is identical from turn to turn, so a
 * model server's prompt cache keeps serving it instead of re-reading everything.
 */
export function recentHistoryWindow<T extends { seq: number; content: string }>(
  messages: readonly T[],
  budget = RECENT_HISTORY_TOKENS,
): { messages: T[]; trimmed: boolean } {
  const count = messages.length;
  if (count <= MIN_RECENT_MESSAGES) return { messages: [...messages], trimmed: false };
  const fromHere = new Array<number>(count + 1).fill(0);
  for (let index = count - 1; index >= 0; index -= 1) {
    fromHere[index] = fromHere[index + 1]! + estimateTextTokens(messages[index]!.content);
  }
  if (fromHere[0]! <= budget) return { messages: [...messages], trimmed: false };
  const latestStart = count - MIN_RECENT_MESSAGES;
  for (let index = 1; index <= latestStart; index += 1) {
    const step = Math.floor(messages[index]!.seq / HISTORY_WINDOW_STEP);
    const previousStep = Math.floor(messages[index - 1]!.seq / HISTORY_WINDOW_STEP);
    if (step === previousStep) continue;
    if (fromHere[index]! <= budget) return { messages: messages.slice(index), trimmed: true };
  }
  return { messages: messages.slice(latestStart), trimmed: true };
}
