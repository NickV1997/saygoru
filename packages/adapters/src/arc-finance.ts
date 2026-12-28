import { ArcFinanceInput, ArcProposalToolInput } from "@saygoru/contracts";
import { runAsTenant } from "@saygoru/db";
import { ArcMarketInput } from "./arc-market-input.js";
import type { ExecutorDeps } from "./executor-deps.js";
import type { RunContext, RunSource } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";

type ArcContext = Pick<RunContext, "deps" | "run" | "bot" | "thread"> & {
  source: Pick<RunSource, "ownerStartedRun" | "messagingChannelRun" | "peerMessage">;
};

function privateOwnerChat({ run, bot, thread, source }: ArcContext) {
  return (
    source.ownerStartedRun &&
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
    run.userId === thread.userId
  );
}

// Presence is only a discovery hint. The handler verifies the live session and scope on each call.
export async function arcAvailable(ctx: ArcContext) {
  const { deps, run, bot } = ctx;
  if (!deps.readArcFinance || !privateOwnerChat(ctx)) return false;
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
      ? (deps, actor, agentId) => readArcFinance(deps, actor, agentId, page.data)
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
  const market = ArcMarketInput.safeParse(call.args);
  return invokeArc(
    ctx,
    call,
    "market",
    readArcMarket && market.success
      ? (deps, actor, agentId) => readArcMarket(deps, actor, agentId, market.data)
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
      ? (deps, actor, agentId) => proposeArc(deps, actor, agentId, input.data.draft)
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
  if (!handler || !privateOwnerChat(ctx)) return call.finish(unavailable);
  const { userId, spaceId } = run;
  try {
    if (await ctx.trust.receivedOutsideMessage()) return call.finish(unavailable);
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
  } catch {
    return call.finish(unavailable);
  }
}
