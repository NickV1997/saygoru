import {
  ArcRequestError,
  arcMarket,
  ArcFinanceInput,
  ArcProposalToolInput,
} from "@saygoru/contracts";
import { runAsTenant } from "@saygoru/db";
import { publishMessage } from "./run-messages.js";
import { ArcMarketToolInput, marketChart } from "./arc-market-input.js";
import type { ExecutorDeps } from "./executor-deps.js";
import type { RunContext, RunSource } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";

type ArcContext = Pick<RunContext, "deps" | "run" | "bot" | "thread"> & {
  source: Pick<
    RunSource,
    "ownerStartedRun" | "messagingChannelRun" | "peerMessage"
  >;
};

async function privateArcContext({
  run,
  bot,
  thread,
  source,
  deps,
}: ArcContext) {
  const eligible =
    (run.trigger === "routine" ? !!run.routineId : source.ownerStartedRun) &&
    !source.messagingChannelRun &&
    !source.peerMessage &&
    !thread.groupId &&
    !thread.externalConversationId &&
    !bot.wizard &&
    !bot.archivedAt &&
    run.botId === bot.id &&
    run.threadId === thread.id &&
    (thread.botId ?? thread.temporaryBotId) === bot.id &&
    run.spaceId === bot.spaceId &&
    run.spaceId === thread.spaceId &&
    run.userId === bot.userId &&
    run.userId === thread.userId;
  if (!eligible || run.trigger !== "routine") return eligible;
  const { userId, spaceId, botId, routineId } = run;
  if (!routineId) return false;
  // Only owner-scoped schedules, never externally driven watches.
  try {
    const routine = await runAsTenant({ userId, spaceId }, () =>
      deps.prisma.routine.findFirst({
        where: { id: routineId, userId, spaceId, botId },
        select: { watch: true },
      }),
    );
    return routine?.watch === null;
  } catch {
    return false;
  }
}

// Presence is only a discovery hint. The handler verifies the live session and scope on each call.
export async function arcAvailable(ctx: ArcContext) {
  const { deps, run, bot } = ctx;
  if (!deps.readArcFinance || !(await privateArcContext(ctx))) return false;
  const { userId, spaceId } = run;
  try {
    return Boolean(
      await runAsTenant({ userId, spaceId }, () =>
        deps.prisma.secret.findFirst({
          where: { userId, spaceId, kind: `arc:${bot.id}` },
          select: { id: true },
        }),
      ),
    );
  } catch {
    return false;
  }
}

export async function arcFinanceTool(ctx: RunContext, call: ToolCall) {
  const { readArcFinance } = ctx.deps;
  const page = ArcFinanceInput.safeParse(call.args);
  return invokeArc(
    ctx,
    call,
    "wallet",
    readArcFinance && page.success
      ? (deps, actor, agentId) =>
          readArcFinance(deps, actor, agentId, page.data)
      : undefined,
  );
}

export async function arcDiscoveryTool(ctx: RunContext, call: ToolCall) {
  return invokeArc(
    ctx,
    call,
    "discovery",
    Object.keys(call.args).length ? undefined : ctx.deps.readArcDiscovery,
  );
}

export async function arcMarketTool(ctx: RunContext, call: ToolCall) {
  const { readArcMarket } = ctx.deps;
  const market = ArcMarketToolInput.safeParse(call.args);
  return invokeArc(
    ctx,
    call,
    "market",
    readArcMarket && market.success
      ? async (deps, actor, agentId) => {
          const { chart, ...query } = market.data;
          const result = arcMarket.parse(await readArcMarket(deps, actor, agentId, query));
          if (query.venue === "phoenix") {
            const now = Date.now();
            const isFresh = (time: number) => time <= now && now - time <= 300_000;
            if (result.stats && !isFresh(result.stats.updatedAtMs)) result.stats = null;
            if (result.book && !isFresh(result.book.fetchedAtMs)) result.book = null;
          }
          // The embed supports a narrower spot market set than the candle API.
          const live = query.venue === "phoenix" || (query.symbol === "SOL" && query.interval !== "5m");
          if (!live && !chart) return result;
          const block = {
            ...marketChart(query, result),
            ...(live ? { arcMarket: query, arcMarketView: chart ? "chart" as const : "price" as const } : {}),
          };
          const message = await publishMessage(ctx.deps, ctx.run, "bot", [
            block,
          ]).catch(() => null);
          // Keep the attachment receipt visible when the runtime clips long candle windows.
          return { [chart ? "chartAttached" : "priceAttached"]: Boolean(message), ...result };
        }
      : undefined,
  );
}

export async function arcProposalTool(ctx: RunContext, call: ToolCall) {
  const { proposeArc } = ctx.deps;
  const input = ArcProposalToolInput.safeParse(call.args);
  return invokeArc(
    ctx,
    call,
    "proposal",
    proposeArc && input.success
      ? (deps, actor, agentId) =>
          proposeArc(deps, actor, agentId, input.data.draft)
      : undefined,
  );
}

async function invokeArc(
  ctx: RunContext,
  call: ToolCall,
  kind: "wallet" | "discovery" | "market" | "proposal",
  handler: ExecutorDeps["readArcDiscovery"],
) {
  const {
    run,
    bot,
    deps: { prisma, secretStore },
  } = ctx;
  const unavailable = {
    error: `Arc ${kind} unavailable. Check this agent's Arc connection and permission.`,
  };
  if (!handler || !(await privateArcContext(ctx)))
    return call.finish(unavailable);
  const { userId, spaceId } = run;
  try {
    if (await ctx.trust.receivedOutsideMessage())
      return call.finish(unavailable);
    const data = await runAsTenant({ userId, spaceId }, async () => {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (!user) return unavailable;
      return handler(
        { prisma, secrets: secretStore },
        { userId, spaceId, email: user.email, isDeploymentOwner: false },
        bot.id,
      );
    });
    return call.finish(data);
  } catch (error) {
    const reasons = {
      access: "Check this agent's Arc connection and permission.",
      auth: "Arc rejected the credential (401). Check pairing or expiry.",
      forbidden: "Arc denied this action (403). Check permissions.",
      rate: "Rate limited (429). Wait before retrying.",
      timeout: "Request timed out.",
      network: "Network request failed.",
      service: "Arc or its provider returned a server error.",
      invalid: "Response failed validation. Do not use it.",
      rejected: "Arc rejected the request.",
    };
    const reason =
      error instanceof ArcRequestError
        ? reasons[error.reason]
        : error instanceof Error && error.name === "ZodError"
          ? reasons.invalid
          : "Unexpected failure.";
    return call.finish({ error: `Arc ${kind} unavailable. ${reason}` });
  }
}
