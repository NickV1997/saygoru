import type { MessageBlock, ThreadMessage } from "@saygoru/contracts";
import { expect, it } from "vitest";
import { projectXFeedReplies } from "./x-feed-replies";

const posts = ["11", "22", "33"].map((id) => ({ id, text: `Original ${id}` }));
const feed: MessageBlock = { kind: "x_feed", title: "Following", posts };
const steps: MessageBlock = {
  kind: "steps",
  steps: [{ label: "Read feed", count: 1 }],
};
function message(id: string, blocks: MessageBlock[], runId = "run"): ThreadMessage {
  return {
    id,
    blocks,
    runId,
    role: "bot",
    threadId: "thread",
    seq: 1,
    createdAt: "2026-12-07T00:00:00Z",
  };
}
it("replaces the source card and linked list with one ordered timeline on the final reply", () => {
  const saved = message("source", [feed]);
  const final = message("final", [
    steps,
    {
      kind: "text",
      text: "[Second](https://x.com/i/web/status/22) quotes https://x.com/example/status/999. [First](https://twitter.com/example/status/11?s=20). Again https://x.com/example/status/22",
    },
  ]);
  expect(projectXFeedReplies([saved, final])).toEqual([
    { ...final, blocks: [steps, { ...feed, posts: [posts[1], posts[0]] }] },
  ]);
});
it("keeps ordinary replies and isolates other runs", () => {
  const messages = [
    message("source", [feed]),
    message("answer", [{ kind: "text", text: "https://x.com/other/status/11" }], "other"),
    message("error", [{ kind: "text", text: "The second lookup failed." }]),
  ];
  expect(projectXFeedReplies(messages)).toEqual(messages);
});
it("renders a streamed link using the fetched post and keeps tool progress", () => {
  const live = message("progress:run", [
    steps,
    { kind: "progress", text: "https://x.com/example/status/33" },
  ]);
  expect(projectXFeedReplies([message("source", [feed]), live])[0]?.blocks).toEqual([
    steps,
    { ...feed, posts: [posts[2]] },
  ]);
});
