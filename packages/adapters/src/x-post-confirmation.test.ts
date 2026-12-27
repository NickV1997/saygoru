import { beforeEach, expect, it, vi } from "vitest";
import type { RunContext } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { integrationTools } from "./run-tools-integrations.js";

const { perform, publish } = vi.hoisted(() => ({
  perform: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("./x-account.js", () => ({
  xAccount: () => ({ perform }),
  XAccountError: class extends Error {},
}));
vi.mock("./run-messages.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-messages.js")>()),
  publishMessage: publish,
}));
const post = {
  id: "42",
  text: "Posted text",
  url: "https://x.com/i/web/status/42",
  author: { name: "Demo", username: "demo" },
};
const context = {
  run: { userId: "owner", trigger: "user" },
  bot: { userId: "owner" },
  source: {},
  thread: {},
  deps: {},
} as RunContext;
const call = {
  name: "x_publish_post",
  args: {},
  claimedEffect: true,
  effectKey: "action",
  finish: vi.fn(async (result) => result),
} as unknown as ToolCall;
beforeEach(() => {
  vi.clearAllMocks();
  perform.mockResolvedValue(post);
});
it("records publication before displaying its returned post", async () => {
  const result = await integrationTools.x_publish_post!(context, call);
  expect(call.finish).toHaveBeenCalledExactlyOnceWith(post);
  expect(publish).toHaveBeenCalledWith(
    context.deps,
    context.run,
    "bot",
    [
      {
        kind: "x_feed",
        title: "Posted to X",
        posts: [{ id: "42", text: "Posted text", author: post.author }],
      },
    ],
    undefined,
    "x-feed:action",
  );
  expect(vi.mocked(call.finish).mock.invocationCallOrder[0]).toBeLessThan(
    publish.mock.invocationCallOrder[0]!,
  );
  expect(result).toMatchObject({ ...post, displayedInChat: true });
});
it("keeps the confirmed post URL if chat delivery fails", async () => {
  publish.mockRejectedValueOnce(new Error("storage unavailable"));
  expect(await integrationTools.x_publish_post!(context, call)).toEqual(post);
  expect(perform).toHaveBeenCalledTimes(1);
  expect(call.finish).toHaveBeenCalledTimes(1);
});
