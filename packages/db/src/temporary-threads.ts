import { ACTIVE_RUN_STATUSES } from "@saygoru/core";
import { cancelRunsInTransaction } from "./cancel-runs.js";
import type { PrismaClient } from "./client.js";
import { expireComputerExecutionLeases } from "./computers.js";

/** A temporary chat left open this long without being closed is swept away. */
export const TEMPORARY_THREAD_TTL_MS = 24 * 60 * 60 * 1000;

export async function createTemporaryThread(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; botId: string },
) {
  return prisma.thread.create({
    data: { spaceId: input.spaceId, userId: input.userId, temporaryBotId: input.botId },
    select: { id: true },
  });
}

export async function findTemporaryThread(
  prisma: PrismaClient,
  input: { spaceId: string; userId: string; botId: string; threadId: string },
) {
  return prisma.thread.findFirst({
    where: {
      id: input.threadId,
      spaceId: input.spaceId,
      userId: input.userId,
      temporaryBotId: input.botId,
    },
    select: { id: true },
  });
}

/**
 * Stops whatever is still running and deletes the conversation: messages, events, tasks and
 * runs go with the thread. What the agent did along the way (memories, files, usage) stays.
 * Returns the runs it cancelled so the caller can drop their queued jobs.
 */
export async function deleteTemporaryThreads(
  prisma: PrismaClient,
  where: {
    spaceId?: string;
    userId?: string;
    botId?: string;
    threadId?: string;
    before?: Date;
    idleOnly?: boolean;
  },
): Promise<{ deleted: number; cancelledRunIds: string[]; pending: string[] }> {
  return prisma.$transaction(async (tx) => {
    const threads = await tx.thread.findMany({
      where: {
        temporaryBotId: where.botId ?? { not: null },
        ...(where.threadId ? { id: where.threadId } : {}),
        ...(where.spaceId ? { spaceId: where.spaceId } : {}),
        ...(where.userId ? { userId: where.userId } : {}),
        ...(where.before ? { createdAt: { lt: where.before } } : {}),
      },
      select: { id: true },
    });
    if (!threads.length) return { deleted: 0, cancelledRunIds: [], pending: [] };
    const ids = threads.map((thread) => thread.id);
    const active = await tx.run.findMany({
      where: { threadId: { in: ids }, status: { in: [...ACTIVE_RUN_STATUSES] } },
      select: { id: true, taskId: true, userId: true, spaceId: true, threadId: true },
    });
    const cancelled = (await cancelRunsInTransaction(tx, active, new Date())).map((run) => run.id);
    if (cancelled.length) {
      await expireComputerExecutionLeases(tx, { runId: { in: cancelled } });
      await tx.computer.updateMany({
        where: { executionRunId: { in: cancelled } },
        data: { executionRunId: null, executionBotId: null, executionLeaseExpiresAt: null },
      });
    }
    // The conversation goes now. A thread whose run was just stopped stays, empty, until that
    // run's worker has wound down; deleting it underneath the worker only produces errors.
    await tx.message.deleteMany({ where: { threadId: { in: ids } } });
    const winding = new Set(
      active.filter((run) => cancelled.includes(run.id)).map((run) => run.threadId),
    );
    const { count } = await tx.thread.deleteMany({
      where: { id: { in: ids.filter((id) => !winding.has(id)) } },
    });
    return { deleted: count, cancelledRunIds: cancelled, pending: [...winding] };
  });
}
