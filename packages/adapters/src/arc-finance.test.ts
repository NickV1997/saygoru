import { expect, it, vi } from "vitest";
import { arcAvailable } from "./arc-finance.js";
import { partitionTools } from "./builtin-tool-bridge.js";
import type { RunContext } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { READ_ONLY_AGENT_TOOLS, selectBuiltinToolsForRun } from "./run-tool-selection.js";
import { integrationTools } from "./run-tools-integrations.js";

const owner = { userId: "owner", spaceId: "space" };
function fixture() {
  const readArcFinance = vi.fn().mockResolvedValue({ total: 45 });
  const readArcDiscovery = vi.fn().mockResolvedValue({ tokens: [], predictions: null });
  const readArcMarket = vi.fn().mockResolvedValue({ summary: "market summary" });
  const findFirst = vi.fn().mockResolvedValue({ id: "binding" });
  const prisma = {
    secret: { findFirst },
    user: {
      findUnique: vi.fn().mockResolvedValue({ email: "owner@example.org" }),
    },
  };
  const ctx = {
    run: { ...owner, botId: "bot", threadId: "chat", trigger: "user" },
    bot: { ...owner, id: "bot" },
    thread: { ...owner, id: "chat", botId: "bot" },
    source: { ownerStartedRun: true },
    deps: { readArcFinance, readArcMarket, readArcDiscovery, prisma, secretStore: {} },
    trust: { receivedOutsideMessage: async () => false },
  } as unknown as RunContext;
  const invoke = (args = {}) =>
    integrationTools.arc_finance!(ctx, {
      args,
      finish: async (value: unknown) => value,
    } as ToolCall);
  const market = (args = {}) =>
    integrationTools.arc_market!(ctx, {
      args,
      finish: async (value: unknown) => value,
    } as ToolCall);
  const discovery = (args = {}) =>
    integrationTools.arc_discovery!(ctx, {
      args,
      finish: async (value: unknown) => value,
    } as ToolCall);
  return {
    ctx,
    invoke,
    market,
    discovery,
    readArcDiscovery,
    readArcFinance,
    readArcMarket,
    findFirst,
  };
}

it("lists Arc and Plaid independently and only offers Arc in private owner turns", () => {
  const tools = (
    arcAccess: boolean,
    plaidAccess: boolean,
    trigger = "user",
    groupId: string | null = null,
    messagingChannelRun = false,
  ) =>
    partitionTools(
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: false,
        semanticMemoryEnabled: false,
        trigger,
        groupId,
        messagingChannelRun,
        arcAccess,
        plaidAccess,
      }),
    ).listed.filter((t) =>
      ["arc_finance", "arc_market", "arc_discovery", "arc_propose", "read_finances"].includes(
        t.name,
      ),
    );
  expect(tools(true, true).map((t) => t.name)).toEqual([
    "arc_finance",
    "arc_market",
    "arc_discovery",
    "arc_propose",
    "read_finances",
  ]);
  expect(tools(false, true).map((t) => t.name)).toEqual(["read_finances"]);
  expect(tools(true, false)).toMatchObject([
    {
      name: "arc_finance",
      readOnly: true,
      inputSchema: { additionalProperties: false },
    },
    {
      name: "arc_market",
      readOnly: true,
      inputSchema: {
        additionalProperties: false,
        required: ["venue", "symbol", "interval"],
      },
    },
    {
      name: "arc_discovery",
      readOnly: true,
      inputSchema: { additionalProperties: false },
    },
    {
      name: "arc_propose",
      readOnly: false,
      inputSchema: { additionalProperties: false },
    },
  ]);
  expect(READ_ONLY_AGENT_TOOLS.has("arc_propose")).toBe(false);
  expect(READ_ONLY_AGENT_TOOLS.has("arc_discovery")).toBe(true);
  expect(READ_ONLY_AGENT_TOOLS.has("arc_market")).toBe(true);
  expect(READ_ONLY_AGENT_TOOLS.has("arc_finance")).toBe(true);
  for (const trigger of ["webhook", "bot_message", "routine", "follow_up"])
    expect(tools(true, false, trigger)).toEqual([]);
  expect(tools(true, false, "user", "group")).toEqual([]);
  expect(tools(true, false, "user", null, true)).toEqual([]);
});

it("discovers only this bot's binding and passes trusted actor data to the reader", async () => {
  const { ctx, invoke, readArcFinance, findFirst } = fixture();
  findFirst.mockResolvedValueOnce(null);
  expect(await arcAvailable(ctx)).toBe(false);
  expect(await arcAvailable(ctx)).toBe(true);
  expect(findFirst).toHaveBeenCalledWith({
    where: { ...owner, kind: "arc:bot" },
    select: { id: true },
  });
  expect(await invoke()).toEqual({ total: 45 });
  expect(readArcFinance).toHaveBeenCalledWith(
    { prisma: ctx.deps.prisma, secrets: ctx.deps.secretStore },
    { ...owner, email: "owner@example.org", isDeploymentOwner: false },
    "bot",
    {},
  );
  readArcFinance.mockRejectedValueOnce(new Error("sensitive"));
  expect(await invoke()).toEqual({
    error: expect.stringMatching(/^Arc wallet unavailable\./),
  });
  expect(readArcFinance).toHaveBeenCalledTimes(2);
});

it("accepts only bounded section-specific finance pages", async () => {
  const { invoke, readArcFinance } = fixture();
  for (const args of [{ limit: 1 }, { section: "transactions", offset: 2 }, { section: "transactions", before: "bad" },
    { section: "holdings", offset: -1 }, { section: "positions", limit: 51 }, { section: "holdings", wallet: "other" }]) {
    await invoke(args);
  }
  expect(readArcFinance).not.toHaveBeenCalled();
  const page = { section: "transactions", before: "2".repeat(88), limit: 10 };
  await invoke(page);
  expect(readArcFinance.mock.calls[0]?.slice(2)).toEqual(["bot", page]);
});

const query = { venue: "phoenix", symbol: "SOL", interval: "5m" };

it("passes only strict market queries and trusted actor data, and masks reader errors", async () => {
  const { ctx, market, readArcMarket } = fixture();
  for (const args of [
    {},
    { ...query, agentId: "other" },
    { ...query, symbol: "DOGE" },
    { ...query, venue: "other" },
    { ...query, interval: "1m" },
  ])
    expect(await market(args)).toMatchObject({ error: expect.any(String) });
  expect(readArcMarket).not.toHaveBeenCalled();
  expect(await market(query)).toEqual({ summary: "market summary" });
  expect(readArcMarket).toHaveBeenCalledWith(
    { prisma: ctx.deps.prisma, secrets: ctx.deps.secretStore },
    { ...owner, email: "owner@example.org", isDeploymentOwner: false },
    "bot",
    query,
  );
  readArcMarket.mockRejectedValueOnce(new Error("sensitive"));
  expect(await market({ venue: "spot", symbol: "ETH", interval: "1d" })).toEqual({
    error: expect.stringMatching(/^Arc market unavailable\./),
  });
  expect(readArcMarket).toHaveBeenCalledTimes(2);
});

it("denies forged arguments, outside steering and context mismatches even on direct dispatch", async () => {
  const { ctx, invoke, market, readArcFinance, readArcMarket } = fixture();
  await invoke({ agentId: "other" });
  ctx.trust.receivedOutsideMessage = async () => true;
  await invoke();
  await market(query);
  expect(readArcMarket).not.toHaveBeenCalled();
  expect(readArcFinance).not.toHaveBeenCalled();
  for (const patch of [
    { bot: { wizard: true } },
    { bot: { userId: "other" } },
    { bot: { spaceId: "other" } },
    { thread: { groupId: "group" } },
    { thread: { externalConversationId: "ext" } },
    { thread: { botId: "other" } },
    { source: { ownerStartedRun: false } },
    { source: { messagingChannelRun: true } },
    { source: { peerMessage: {} } },
  ]) {
    const f = fixture();
    Object.assign(f.ctx.bot, patch.bot);
    Object.assign(f.ctx.thread, patch.thread);
    Object.assign(f.ctx.source, patch.source);
    expect(await arcAvailable(f.ctx)).toBe(false);
    expect(await f.invoke()).toMatchObject({ error: expect.any(String) });
    expect(await f.market(query)).toMatchObject({ error: expect.any(String) });
    expect(await f.discovery()).toMatchObject({ error: expect.any(String) });
    expect(f.readArcDiscovery).not.toHaveBeenCalled();
    expect(f.readArcMarket).not.toHaveBeenCalled();
    expect(f.readArcFinance).not.toHaveBeenCalled();
    expect(f.findFirst).not.toHaveBeenCalled();
  }
});

it("dispatches only strict proposals from a private owner chat without outside steering", async () => {
  const { ctx } = fixture();
  const receipt = {
    status: "draft",
    reviewUrl: "https://arc.example/agent/review?id=ae6edb1c-e525-47e4-a779-e04c8c494c99",
  };
  const propose = vi.fn().mockResolvedValue(receipt);
  ctx.deps.proposeArc = propose;
  const draft = {
    kind: "prediction",
    requestId: "f6dd1880-ce73-4820-bcab-b05504cffedf",
    marketId: "market",
    outcome: "no",
    amountUsd: "4.50",
  };
  const invoke = (args: object) =>
    integrationTools.arc_propose!(ctx, {
      args,
      finish: async (value: unknown) => value,
    } as ToolCall);
  for (const args of [
    { draft, agentId: "other" },
    { draft: { ...draft, sign: true } },
    { draft: { ...draft, amountUsd: 4.5 } },
  ])
    expect(await invoke(args)).toHaveProperty("error");
  ctx.trust.receivedOutsideMessage = async () => true;
  expect(await invoke({ draft })).toHaveProperty("error");
  ctx.trust.receivedOutsideMessage = async () => false;
  Object.assign(ctx.thread, { groupId: "group" });
  expect(await invoke({ draft })).toHaveProperty("error");
  expect(propose).not.toHaveBeenCalled();
  Object.assign(ctx.thread, { groupId: null });
  expect(await invoke({ draft })).toEqual(receipt);
  expect(propose).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining(owner),
    "bot",
    draft,
  );
});

it("reads discovery only for the current owner and agent without arguments", async () => {
  const { ctx, discovery, readArcDiscovery } = fixture();
  expect(await discovery()).toEqual({ tokens: [], predictions: null });
  expect(readArcDiscovery).toHaveBeenCalledWith(
    { prisma: ctx.deps.prisma, secrets: ctx.deps.secretStore },
    { ...owner, email: "owner@example.org", isDeploymentOwner: false },
    "bot",
  );
  await discovery({ agentId: "other" });
  ctx.trust.receivedOutsideMessage = async () => true;
  await discovery();
  expect(readArcDiscovery).toHaveBeenCalledTimes(1);
});

it("forwards exact Jupiter swap terms only, never metadata or signing payloads", async () => {
  const { ctx } = fixture();
  const propose = vi.fn().mockResolvedValue({ status: "draft" });
  ctx.deps.proposeArc = propose;
  const draft = {
    kind: "swap",
    requestId: "f6dd1880-ce73-4820-bcab-b05504cffedf",
    inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    outputMint: "So11111111111111111111111111111111111111112",
    amount: "1.000001",
    slippageBps: 35,
  };
  const invoke = (terms: object) =>
    integrationTools.arc_propose!(ctx, {
      args: { draft: terms },
      finish: async (value: unknown) => value,
    } as ToolCall);
  for (const extra of [{ decimals: 9 }, { transaction: "opaque" }, { verified: true }])
    expect(await invoke({ ...draft, ...extra })).toHaveProperty("error");
  expect(propose).not.toHaveBeenCalled();
  await invoke(draft);
  expect(propose).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(owner), "bot", draft);
});

it("passes exact SPL drafts without accepting supplied token-program or account metadata", async () => {
  const { ctx } = fixture();
  const propose = vi.fn().mockResolvedValue({ status: "draft" });
  ctx.deps.proposeArc = propose;
  const draft = {
    kind: "transfer",
    requestId: "f6dd1880-ce73-4820-bcab-b05504cffedf",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    recipient: "9xQeWvG816bUx9EPfEZKjPZ1J7TW1QKRd82eJUnn7mJ",
    amount: "9007199254.740993",
  };
  const invoke = (changes: object) =>
    integrationTools.arc_propose!(ctx, {
      args: { draft: { ...draft, ...changes } },
      finish: async (value: unknown) => value,
    } as ToolCall);
  for (const changes of [
    { tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
    { destinationTokenAccount: draft.recipient },
    { decimals: 6 },
    { amount: 1 },
    { mint: "USDC" },
  ])
    expect(await invoke(changes)).toHaveProperty("error");
  expect(propose).not.toHaveBeenCalled();
  expect(await invoke({})).toEqual({ status: "draft" });
  expect(propose).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining(owner),
    "bot",
    draft,
  );
});
