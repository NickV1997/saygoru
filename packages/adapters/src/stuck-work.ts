import type { JobPublisher } from "@saygoru/adapter-kit";
import { runContinueJob } from "@saygoru/adapter-kit";
import type { StuckWorkStatus } from "@saygoru/core";
import {
  isStuckWorkStatus,
  STUCK_WORK_STATUSES,
  stuckWorkAgeMs,
  stuckWorkExpireAfterMs,
} from "@saygoru/core";
import type { PrismaClient, ThreadEvents } from "@saygoru/db";
import { expireStuckRun, withTransactionRetry } from "@saygoru/db";
import { getLogger } from "@saygoru/logging";

type StuckCursor = { at: Date; id: string };

type StuckCandidate = {
  id: string;
  status: StuckWorkStatus;
  updatedAt: Date;
  threadId: string;
};

/** Cancel queued runs and human waits that have been sitting still for too long. */
export async function reconcileStuckWork(deps: {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events?: ThreadEvents;
  now: Date;
  batchSize: number;
  cursor?: StuckCursor;
}): Promise<StuckCursor | undefined> {
  const cursorFilter = deps.cursor
    ? {
        OR: [
          { updatedAt: { gt: deps.cursor.at } },
          { updatedAt: deps.cursor.at, id: { gt: deps.cursor.id } },
        ],
      }
    : undefined;
  const runs = await deps.prisma.run.findMany({
    where: {
      AND: [
        {
          OR: STUCK_WORK_STATUSES.map((status) => ({
            status,
            updatedAt: { lte: new Date(deps.now.getTime() - stuckWorkExpireAfterMs(status)) },
          })),
        },
        ...(cursorFilter ? [cursorFilter] : []),
      ],
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: deps.batchSize,
    select: { id: true, status: true, updatedAt: true, threadId: true },
  });

  for (const run of runs) {
    const candidate = readyStuckRun(run, deps.now);
    if (!candidate) continue;
    try {
      await expireOne(deps, candidate);
    } catch (error) {
      getLogger().error("stuck work", error);
    }
  }

  const last = runs.at(-1);
  if (runs.length < deps.batchSize || !last || !(last.updatedAt instanceof Date)) return undefined;
  return { at: last.updatedAt, id: last.id };
}

function readyStuckRun(
  run: { id: string; status?: string; updatedAt?: Date; threadId?: string },
  now: Date,
): StuckCandidate | null {
  if (!run.status || !isStuckWorkStatus(run.status)) return null;
  if (!(run.updatedAt instanceof Date) || !run.threadId) return null;
  if (stuckWorkAgeMs(run.updatedAt, now) < stuckWorkExpireAfterMs(run.status)) return null;
  return { id: run.id, status: run.status, updatedAt: run.updatedAt, threadId: run.threadId };
}

async function expireOne(
  deps: { prisma: PrismaClient; jobs: JobPublisher; events?: ThreadEvents; now: Date },
  run: StuckCandidate,
) {
  const expired = await withTransactionRetry(() =>
    deps.prisma.$transaction((tx) =>
      expireStuckRun(tx, {
        runId: run.id,
        threadId: run.threadId,
        status: run.status,
        updatedAt: run.updatedAt,
        now: deps.now,
      }),
    ),
  );
  if (!expired) return;
  await deps.events?.notify(run.threadId, expired.seq).catch((error) => {
    getLogger().error("stuck work realtime update", error);
  });
  if (expired.continuationRunId) {
    await deps.jobs.enqueue(runContinueJob(expired.continuationRunId)).catch((error) => {
      getLogger().error("stuck work continuation", error);
    });
  }
}
