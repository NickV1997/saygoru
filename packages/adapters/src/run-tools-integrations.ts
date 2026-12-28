import { XTimelinePost } from "@saygoru/contracts";
import { normalizedHttpUrl } from "@saygoru/core/egress";
import { arcDiscoveryTool, arcFinanceTool, arcMarketTool, arcProposalTool } from "./arc-finance.js";
import { executeCloudAgentTool } from "./cloud-agent-service.js";
import { collectLogIds } from "./composio-connector.js";
import { connectApp } from "./connect-app.js";
import { addMcpServerFromTool } from "./mcp-server-tool.js";
import { FinanceError, plaidFinance } from "./plaid.js";
import type { RunContext } from "./run-context.js";
import { runScopedToolExecutionId } from "./run-effects.js";
import { isUniqueViolation, publishMessage } from "./run-messages.js";
import { flushProgress, publishMidTurnNarration, showNarrationStatus } from "./run-progress.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { pairFromWizard } from "./tailnet-pairing.js";
import { syncFromWizard } from "./tailnet-sync.js";
import { webFetchFromTool, webSearchFromTool } from "./web-tools.js";
import { XAccountError, xAccount } from "./x-account.js";

export async function cloudAgentTool(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, context } = ctx;
  const { name, args, effectKey } = call;
  return call.finish(
    await executeCloudAgentTool(
      { ...deps, cloudAgent: ctx.providers.cloudAgent },
      { ...context, operationId: effectKey, botId: bot.id },
      run,
      name,
      args,
    ),
  );
}

export async function connectorTool(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot, thread, context } = ctx;
  const { name, args, effectKey, connectorCall } = call;
  if (deps.connector) {
    let result: unknown = { error: `unknown tool ${name}` };
    for await (const event of deps.connector.execute(
      { ...connectorCall, tool: name, args, executionId: effectKey },
      context,
    )) {
      if (event.type === "result") {
        result = event.data;
        const logIds = collectLogIds(event.data);
        for (const logId of logIds) {
          await deps.events.append({
            spaceId: run.spaceId,
            threadId: thread.id,
            botId: bot.id,
            runId: run.id,
            type: "effect.recorded",
            payload: { tool: name, logId },
          });
        }
      }
      if (event.type === "error") {
        result = { error: event.message };
        for (const logId of event.logIds ?? []) {
          await deps.events.append({
            spaceId: run.spaceId,
            threadId: thread.id,
            botId: bot.id,
            runId: run.id,
            type: "effect.recorded",
            payload: { tool: name, logId },
          });
        }
      }
    }
    return call.finish(result);
  }
  return call.finish({ error: `unknown tool ${name}` });
}

async function xTool(ctx: RunContext, call: ToolCall) {
  if (
    ctx.run.userId !== ctx.bot.userId ||
    ctx.bot.wizard ||
    ctx.source.messagingChannelRun ||
    ctx.thread.externalConversationId ||
    !["user", "routine", "call_end"].includes(ctx.run.trigger)
  )
    return call.finish({ error: "Access X from the owner's chat or routine." });
  if (call.name === "x_publish_post" && !call.claimedEffect) {
    if (!call.applied) return { error: "Posting requires a recorded action." };
    const existing = await call.claimOrReturn("intended");
    if (existing !== undefined) return existing;
  }
  const result = await xAccount(ctx.deps, ctx.run)
    .perform(call.name, call.args)
    .catch((error) => ({
      error: error instanceof XAccountError ? error.message : "Could not complete the X request.",
    }));
  if ("error" in result || ctx.run.trigger !== "user" || call.args.display === false)
    return call.finish(result);

  // Record a confirmed write before attempting the separate chat delivery.
  const published = call.name === "x_publish_post";
  const confirmed = published ? await call.finish(result) : undefined;
  if (published && confirmed !== result) return confirmed;
  try {
    const posts = XTimelinePost.array().parse("posts" in result ? result.posts : [result]);
    const title = published
      ? "Posted to X"
      : call.name === "x_read_post"
        ? "X post"
        : call.args.username
          ? `@${String(call.args.username).replace(/^@/, "")}`
          : "Following";
    const clientNonce = `x-feed:${call.effectKey}`;
    try {
      await publishMessage(
        ctx.deps,
        ctx.run,
        "bot",
        [{ kind: "x_feed", title, posts }],
        undefined,
        clientNonce,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const displayed = await ctx.deps.prisma.message.findFirst({
        where: { threadId: ctx.thread.id, clientNonce },
        select: { id: true },
      });
      if (!displayed) throw error;
    }
    const displayed = { ...result, displayedInChat: true };
    return published ? displayed : call.finish(displayed);
  } catch {
    // The canonical URL still confirms publication if the card could not be saved.
    return published ? confirmed : call.finish(result);
  }
}

/** Web, cloud agents, MCP servers, app connections and connector tools. */
export const integrationTools: ToolHandlers = {
  x_read_post: xTool,
  x_read_feed: xTool,
  x_publish_post: xTool,
  arc_finance: arcFinanceTool,
  arc_discovery: arcDiscoveryTool,
  arc_market: arcMarketTool,
  arc_propose: arcProposalTool,
  async read_finances(ctx, call) {
    if (
      ctx.thread.groupId ||
      ctx.source.messagingChannelRun ||
      ctx.bot.wizard ||
      ctx.run.trigger === "webhook" ||
      ctx.run.userId !== ctx.bot.userId
    )
      return call.finish({ error: "Open a private agent chat in Saygoru to review finances." });
    try {
      return call.finish(
        await plaidFinance(ctx.deps, ctx.run).forAgent(
          ctx.bot.id,
          call.args,
          ctx.source.peerMessage?.fromBotId,
        ),
      );
    } catch (error) {
      return call.finish({
        error: error instanceof FinanceError ? error.message : "Could not load finance data.",
      });
    }
  },
  async web_search(ctx, call) {
    const { context } = ctx;
    const { args } = call;
    const found = await webSearchFromTool(ctx.providers.web, context, args);
    // A result's exact URL was chosen by the search index, not by text in this run.
    for (const hit of ("results" in found && found.results) || []) {
      const url = normalizedHttpUrl(hit.url);
      if (url) ctx.trust.searchResultUrls.add(url);
    }
    return call.finish(found);
  },
  async web_fetch(ctx, call) {
    const { context } = ctx;
    const { args } = call;
    return call.finish(await webFetchFromTool(ctx.providers.web, context, args));
  },
  async add_mcp_server(ctx, call) {
    const { deps, run, bot } = ctx;
    const { args, executionId } = call;
    return call.finish(await addMcpServerFromTool(deps, run, bot.id, args, executionId));
  },
  async pair_team_computer(ctx, call) {
    if (
      !ctx.bot.wizard ||
      ctx.run.trigger !== "user" ||
      ctx.run.userId !== ctx.bot.userId ||
      ctx.thread.groupId ||
      ctx.thread.externalConversationId ||
      ctx.source.messagingChannelRun
    )
      return call.finish({ error: "Open your private Wizard chat to pair a laptop." });
    const { peerId } = call.args;
    if (peerId !== undefined && (typeof peerId !== "string" || !peerId || peerId.length > 150))
      return call.finish({ error: "Invalid peer selection." });
    return call.finish(
      await (call.args.action === "manual"
        ? pairFromWizard(ctx.deps.prisma, ctx.run.userId, peerId)
        : syncFromWizard(ctx.deps.prisma, ctx.run.userId, call.args.action === "sync", peerId)
      ).catch((error) => ({
        error:
          error instanceof Error && error.message.startsWith("Start Tailscale")
            ? error.message
            : "Pairing could not finish. Check the laptop and retry.",
      })),
    );
  },
  async connect_app(ctx, call) {
    const { deps, run, runId, context } = ctx;
    const { args, executionId, applied } = call;
    if (
      typeof args.app === "string" &&
      ["twitter", "x", "x (twitter)"].includes(args.app.trim().toLowerCase())
    ) {
      const profile = await xAccount(deps, run).status();
      return call.finish({
        connected: Boolean(profile),
        setupPath: "/app/twitter",
        instruction: "Manage X developer keys in Saygoru Apps → X.",
      });
    }
    if (typeof args.app === "string" && args.app.trim().toLowerCase() === "plaid") {
      const finance = plaidFinance(deps, run);
      const connected = await finance.connected();
      const role =
        connected &&
        !ctx.thread.groupId &&
        !ctx.source.messagingChannelRun &&
        !ctx.bot.wizard &&
        ctx.run.userId === ctx.bot.userId
          ? await finance.agentRole(ctx.bot.id)
          : "none";
      return call.finish({
        connected,
        role,
        setupPath: "/app/finance",
        instruction: connected
          ? role === "none"
            ? "Plaid is linked. The owner can manage agent permissions in Connect apps → Plaid."
            : "Plaid is connected. Use read_finances in private chat within the granted role."
          : "Open Connect apps → Plaid to finish linking a bank and manage agent access.",
      });
    }
    await flushProgress(ctx);
    await showNarrationStatus(ctx, await publishMidTurnNarration(ctx, true));
    return call.finish(
      await connectApp(
        deps,
        deps.connectors?.managedProviders?.() ?? [],
        context,
        run,
        args.app,
        applied?.effect.id ?? runScopedToolExecutionId(runId, executionId),
      ),
    );
  },
};
