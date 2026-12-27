import type { JobPublisher } from "@saygoru/adapter-kit";
import { stuckWorkStatusMessage } from "@saygoru/core";
import type { PrismaClient, ThreadEvents } from "@saygoru/db";
import { describe, expect, it, vi } from "vitest";
import { createJobReconciler } from "./job-reconciler.js";
import { reconcileStuckWork } from "./stuck-work.js";

const now = new Date("2026-09-28T16:00:00.000Z");

function age(hours: number) {
  return new Date(now.getTime() - hours * 60 * 60 * 1000);
}

function candidate(status: "queued" | "waiting_input" | "waiting_takeover", hours: number) {
  return {
    id: `run-${status}`,
    status,
    updatedAt: age(hours),
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "bot-1",
    userId: "user-1",
    taskId: "task-1",
  };
}

function publisher() {
  const enqueue = vi.fn(async () => undefined);
  const jobs: JobPublisher = {
    enqueue,
    cancel: async () => undefined,
    close: async () => undefined,
  };
  return { jobs, enqueue };
}

describe("reconcileStuckWork", () => {
  it("ignores a young queue and a row the scan cannot classify", async () => {
    const prisma = {
      run: {
        findMany: vi.fn(async () => [
          candidate("queued", 1),
          { id: "partial", updatedAt: age(30) },
        ]),
      },
      $transaction: vi.fn(),
    } as unknown as PrismaClient & { $transaction: ReturnType<typeof vi.fn> };
    const { jobs, enqueue } = publisher();

    await reconcileStuckWork({ prisma, jobs, now, batchSize: 100 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("cancels a day-old queue with a status line", async () => {
    const run = candidate("queued", 25);
    const client = expireClient(run);
    const { jobs, enqueue } = publisher();
    const notify = vi.fn(async () => undefined);

    const cursor = await reconcileStuckWork({
      prisma: client as unknown as PrismaClient,
      jobs,
      events: { notify } as unknown as ThreadEvents,
      now,
      batchSize: 100,
    });

    expect(cursor).toBeUndefined();
    expect(client.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: "system",
        blocks: [{ kind: "meta", text: stuckWorkStatusMessage("queued") }],
      }),
    });
    expect(notify).toHaveBeenCalledWith("thread-1", 8);
    expect(enqueue).toHaveBeenCalledWith({
      name: "run.continue",
      payload: { runId: "run-next" },
      replaceKey: "run:run-next",
    });
  });

  it("leaves a question that has waited only a few hours", async () => {
    const run = candidate("waiting_input", 6);
    const client = expireClient(run);
    const { jobs } = publisher();
    await reconcileStuckWork({
      prisma: client as unknown as PrismaClient,
      jobs,
      now,
      batchSize: 100,
    });
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it("cancels a takeover nobody acted on after half an hour", async () => {
    const young = candidate("waiting_takeover", 29 / 60);
    const youngClient = expireClient(young);
    const { jobs } = publisher();
    await reconcileStuckWork({
      prisma: youngClient as unknown as PrismaClient,
      jobs,
      now,
      batchSize: 100,
    });
    expect(youngClient.$transaction).not.toHaveBeenCalled();

    const run = candidate("waiting_takeover", 0.5);
    const client = expireClient(run);
    await reconcileStuckWork({
      prisma: client as unknown as PrismaClient,
      jobs,
      events: { notify: vi.fn(async () => undefined) } as unknown as ThreadEvents,
      now,
      batchSize: 100,
    });

    expect(client.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: "system",
        blocks: [{ kind: "meta", text: stuckWorkStatusMessage("waiting_takeover") }],
      }),
    });
  });

  it("asks only for takeovers past half an hour and other work past a day", async () => {
    const findMany = vi.fn(async () => []);
    const prisma = { run: { findMany } } as unknown as PrismaClient;
    const { jobs } = publisher();

    await reconcileStuckWork({ prisma, jobs, now, batchSize: 100 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                { status: "queued", updatedAt: { lte: age(24) } },
                { status: "waiting_input", updatedAt: { lte: age(24) } },
                { status: "waiting_takeover", updatedAt: { lte: age(0.5) } },
              ],
            },
          ],
        },
      }),
    );
  });

  it("does not write a status line when the cancel loses the race", async () => {
    const run = candidate("waiting_takeover", 25);
    const client = expireClient(run, { cancelled: 0 });
    const { jobs } = publisher();

    await reconcileStuckWork({
      prisma: client as unknown as PrismaClient,
      jobs,
      now,
      batchSize: 100,
    });

    expect(client.message.create).not.toHaveBeenCalled();
  });

  it("pages through the scan with a cursor", async () => {
    const first = candidate("queued", 1);
    const second = { ...candidate("waiting_input", 2), id: "run-next-page" };
    const seen: unknown[] = [];
    const prisma = {
      run: {
        findMany: vi.fn(async (args: { where?: { AND?: unknown[] } }) => {
          seen.push(args.where);
          const paged = JSON.stringify(args.where).includes(first.id);
          return paged ? [second] : [first];
        }),
      },
    } as unknown as PrismaClient;
    const { jobs } = publisher();

    const cursor = await reconcileStuckWork({ prisma, jobs, now, batchSize: 1 });
    expect(cursor).toEqual({ at: first.updatedAt, id: first.id });
    await reconcileStuckWork({ prisma, jobs, now, batchSize: 1, cursor });

    expect(seen[1]).toMatchObject({
      AND: [
        expect.anything(),
        {
          OR: [
            { updatedAt: { gt: first.updatedAt } },
            { updatedAt: first.updatedAt, id: { gt: first.id } },
          ],
        },
      ],
    });
  });
  it("continues the other scans when the stuck query fails", async () => {
    const prisma = {
      run: {
        findMany: vi.fn(async (args: { where?: unknown }) => {
          if (JSON.stringify(args.where).includes("waiting_takeover")) {
            throw new Error("stuck down");
          }
          return [];
        }),
      },
      routine: { findMany: vi.fn(async () => []) },
      computer: { findMany: vi.fn(async () => []) },
      messagingOutbound: { findFirst: vi.fn(async () => null) },
    } as unknown as PrismaClient;
    const { jobs } = publisher();

    await createJobReconciler({ prisma, jobs }).reconcileOnce();

    expect(prisma.routine.findMany).toHaveBeenCalled();
  });
});

function expireClient(run: ReturnType<typeof candidate>, options?: { cancelled?: number }) {
  const client = {
    externalEffect: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    run: {
      findMany: vi.fn(async () => [run]),
      updateMany: vi.fn(async () => ({ count: options?.cancelled ?? 1 })),
      findUnique: vi
        .fn()
        .mockResolvedValueOnce({ status: run.status, updatedAt: run.updatedAt, startedAt: null })
        .mockResolvedValue({ status: "cancelled", startedAt: null }),
      findUniqueOrThrow: vi.fn(async () => ({
        spaceId: run.spaceId,
        threadId: run.threadId,
        botId: run.botId,
        taskId: run.taskId,
      })),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "run-next" })),
    },
    attempt: { updateMany: vi.fn(async () => ({ count: 1 })) },
    task: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async () => ({ id: "task-next" })),
    },
    thread: { update: vi.fn(async () => ({ nextMessageSeq: 2, nextEventSeq: 9 })) },
    message: {
      create: vi.fn(async () => ({ id: "message-expired", seq: 1 })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    event: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ seq: 8 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    computerExecutionLease: { updateMany: vi.fn(async () => ({ count: 1 })) },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    steeringMessage: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findMany: vi.fn(async () => [
        {
          id: "steer-1",
          userId: "user-1",
          originTrigger: null,
          message: { id: "message-steer", blocks: [], seq: 1 },
        },
      ]),
    },
    $queryRaw: vi.fn(async () => []),
  };
  return Object.assign(client, {
    $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client)),
  });
}
