import type { MessageBlock, ThreadMessage } from "@saygoru/contracts";

type Feed = Extract<MessageBlock, { kind: "x_feed" }>;

// Only a saved post from this run can supply the contents of a card.
function linkedPosts(text: string, posts: Map<string, Feed["posts"][number]>) {
  const selected = new Set<Feed["posts"][number]>();
  for (const match of text.matchAll(
    /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/(?:i\/web|\w+)\/status\/(\d{1,22})(?![\w])/gi,
  )) {
    const post = posts.get(match[1]!);
    if (post) selected.add(post);
  }
  return [...selected];
}

export function projectXFeedReplies(messages: ThreadMessage[]): ThreadMessage[] {
  const runs = new Map<string, { feeds: Feed[]; posts: Map<string, Feed["posts"][number]> }>();
  const replacements = new Map<ThreadMessage, MessageBlock[]>();
  const folded = new Set<Feed>();
  for (const message of messages) {
    if (!message.runId || message.role !== "bot") continue;
    for (const block of message.blocks) {
      if (block.kind !== "x_feed") continue;
      const run = runs.get(message.runId) ?? {
        feeds: [] as Feed[],
        posts: new Map<string, Feed["posts"][number]>(),
      };
      run.feeds.push(block);
      for (const post of block.posts) run.posts.set(post.id, post);
      runs.set(message.runId, run);
    }
  }
  if (!runs.size) return messages;
  for (const message of messages) {
    const run = message.runId && runs.get(message.runId);
    if (!run || message.role !== "bot") continue;
    const isLive = message.id.startsWith("progress:");
    const textBlocks = message.blocks.filter(
      (block) => block.kind === "text" || (isLive && block.kind === "progress"),
    );
    const selected = linkedPosts(
      textBlocks.map((block) => ("text" in block ? block.text : "")).join("\n"),
      run.posts,
    );
    if (!selected.length) continue;
    const selectedIds = new Set(selected.map((post) => post.id));
    const sources = run.feeds.filter((source) =>
      source.posts.some((post) => selectedIds.has(post.id)),
    );
    const feed: Feed = {
      kind: "x_feed",
      title: sources.length === 1 ? sources[0]!.title : "X posts",
      posts: selected,
    };
    const first = textBlocks[0];
    replacements.set(
      message,
      message.blocks.flatMap((block): MessageBlock[] =>
        block === first ? [feed] : textBlocks.some((text) => text === block) ? [] : [block],
      ),
    );
    for (const source of sources) folded.add(source);
  }
  if (!folded.size) return messages;
  return messages.flatMap((message) => {
    const replacement = replacements.get(message);
    if (replacement) return [{ ...message, blocks: replacement }];
    if (!message.blocks.some((block) => block.kind === "x_feed" && folded.has(block)))
      return [message];
    const blocks = message.blocks.filter((block) => block.kind !== "x_feed" || !folded.has(block));
    return blocks.length ? [{ ...message, blocks }] : [];
  });
}
