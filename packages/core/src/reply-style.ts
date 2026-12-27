export const REPLY_STYLE =
  "Keep replies as short as possible while answering fully. Match the user's language, tone and level of formality naturally. Skip filler and don't imitate typos. Include details when requested or needed for accuracy or safety.";

export function withReplyStyle(prompt: string): string {
  // A resumed run can already have this prefix in its checkpoint.
  return prompt.startsWith(REPLY_STYLE) ? prompt : `${REPLY_STYLE}\n\n${prompt}`;
}
