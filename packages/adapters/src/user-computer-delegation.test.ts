import type { PrismaClient } from "@saygoru/db";
import { describe, expect, it, vi } from "vitest";
import { userComputerOwnerForRun } from "./run-tools-user-computer.js";

const child = {
  id: "child-run",
  botId: "child-bot",
  threadId: "group-thread",
  spaceId: "space-1",
  userId: "user-1",
  trigger: "follow_up",
};
const source = {
  role: "bot",
  threadId: child.threadId,
  botId: "parent-bot",
  runId: "parent-run",
  blocks: [],
};
type AccessInput = Parameters<typeof userComputerOwnerForRun>[1];
type AccessRecord = AccessInput["run"] & { sourceMessage: AccessInput["sourceMessage"] };
const parent: AccessRecord = {
  ...child,
  id: "parent-run",
  botId: "parent-bot",
  trigger: "user",
  sourceMessage: { role: "user", threadId: child.threadId, blocks: [] },
};
function fixture(overrides: Partial<typeof parent> = {}) {
  const record = { ...parent, ...overrides };
  const findFirst = vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    if (
      where.id !== record.id ||
      where.botId !== record.botId ||
      where.userId !== record.userId ||
      where.spaceId !== record.spaceId
    )
      return null;
    return record;
  });
  const findUnique = vi.fn(async () => ({
    role: "bot",
    botId: "parent-bot",
    runId: "parent-run",
    blocks: [{ kind: "bot_message_sent", toBotId: child.botId }],
  }));
  const prisma = { run: { findFirst }, message: { findUnique } } as unknown as Pick<
    PrismaClient,
    "run" | "message"
  >;
  const resolve = (input: Partial<Parameters<typeof userComputerOwnerForRun>[1]> = {}) =>
    userComputerOwnerForRun(prisma, {
      run: child,
      botUserId: "user-1",
      messagingChannelRun: false,
      sourceMessage: source,
      ...input,
    });
  return { resolve, findFirst, findUnique };
}

describe("host access through agent delegation", () => {
  it("follows multiple handoffs to the original owner request", async () => {
    const f = fixture();
    const middle = {
      ...parent,
      trigger: "follow_up",
      sourceMessage: {
        ...source,
        botId: "root-bot",
        runId: "root-run",
      },
    };
    const root = { ...parent, id: "root-run", botId: "root-bot" };
    f.findFirst.mockImplementation(async ({ where }) => (where.id === middle.id ? middle : root));
    await expect(f.resolve()).resolves.toBe("user-1");
    expect(f.findFirst).toHaveBeenCalledTimes(2);
    expect(f.findFirst.mock.calls[1]![0].where).toMatchObject({
      id: "root-run",
      botId: "root-bot",
      userId: child.userId,
      spaceId: child.spaceId,
    });
  });
  it("authorizes a same-owner group handoff rooted in the owner's request", async () => {
    const f = fixture();
    await expect(f.resolve()).resolves.toBe("user-1");
    expect(f.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "parent-run",
          botId: "parent-bot",
          userId: "user-1",
          spaceId: "space-1",
          bot: { userId: "user-1", spaceId: "space-1", archivedAt: null },
        },
      }),
    );
  });

  it.each(["bot_message", "follow_up"])(
    "authorizes a peer message only through its recorded outbound delivery (%s)",
    async (trigger) => {
      const f = fixture();
      await expect(
        f.resolve({
          run: { ...child, trigger },
          sourceMessage: {
            role: "user",
            threadId: child.threadId,
            blocks: [
              {
                kind: "bot_message_received",
                fromBotId: "parent-bot",
                returnToMessageId: "outbound-message",
              },
            ],
          },
        }),
      ).resolves.toBe("user-1");
      expect(f.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "outbound-message" } }),
      );
    },
  );
  it("does not treat a queued peer message's user role as an owner request", async () => {
    const f = fixture({ trigger: "routine" });
    await expect(
      f.resolve({
        sourceMessage: {
          role: "user",
          threadId: child.threadId,
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "parent-bot",
              returnToMessageId: "outbound-message",
            },
          ],
        },
      }),
    ).resolves.toBeUndefined();
    expect(f.findFirst).toHaveBeenCalledTimes(1);
  });

  it.each(["routine", "messaging", "webhook", "created"])(
    "does not turn a %s origin into host access through a handoff",
    async (trigger) => {
      await expect(fixture({ trigger }).resolve()).resolves.toBeUndefined();
    },
  );
  it.each([{ userId: "other-user" }, { spaceId: "other-space" }, { botId: "other-bot" }])(
    "refuses a parent outside the recorded scope: %o",
    async (scope) => {
      await expect(fixture(scope).resolve()).resolves.toBeUndefined();
    },
  );
  it("refuses another member's bot and channel traffic before looking up lineage", async () => {
    const f = fixture();
    await expect(f.resolve({ botUserId: "other-user" })).resolves.toBeUndefined();
    await expect(f.resolve({ messagingChannelRun: true })).resolves.toBeUndefined();
    expect(f.findFirst).not.toHaveBeenCalled();
  });
  it("refuses missing sender metadata and unrelated source threads", async () => {
    const f = fixture();
    await expect(f.resolve({ sourceMessage: { ...source, runId: null } })).resolves.toBeUndefined();
    await expect(
      f.resolve({ sourceMessage: { ...source, threadId: "other-thread" } }),
    ).resolves.toBeUndefined();
    expect(f.findFirst).not.toHaveBeenCalled();
  });
  it("refuses an origin message from a different thread", async () => {
    await expect(
      fixture({
        sourceMessage: {
          role: "user",
          threadId: "other-thread",
          blocks: [],
        },
      }).resolve(),
    ).resolves.toBeUndefined();
  });
  it("refuses an outbound message addressed to a different agent", async () => {
    const f = fixture();
    f.findUnique.mockResolvedValue({
      role: "bot",
      botId: "parent-bot",
      runId: "parent-run",
      blocks: [{ kind: "bot_message_sent", toBotId: "other-bot" }],
    });
    await expect(
      f.resolve({
        run: { ...child, trigger: "bot_message" },
        sourceMessage: {
          role: "user",
          threadId: child.threadId,
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "parent-bot",
              returnToMessageId: "outbound-message",
            },
          ],
        },
      }),
    ).resolves.toBeUndefined();
    expect(f.findFirst).not.toHaveBeenCalled();
  });
  it("stops on cyclic lineage", async () => {
    const f = fixture();
    f.findFirst.mockResolvedValue({
      ...parent,
      trigger: "follow_up",
      sourceMessage: { ...source, role: "bot", runId: parent.id },
    });
    await expect(f.resolve()).resolves.toBeUndefined();
    expect(f.findFirst).toHaveBeenCalledTimes(2);
  });
});
