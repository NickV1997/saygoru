import { readFileSync } from "node:fs";
import { arcMarket, ArcRequestError } from "@saygoru/contracts";
import { expect, it, vi } from "vitest";
import { arcAvailable } from "./arc-finance.js";
import { partitionTools } from "./builtin-tool-bridge.js";
import type { RunContext } from "./run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import {
  READ_ONLY_AGENT_TOOLS,
  selectBuiltinToolsForRun,
} from "./run-tool-selection.js";
import { integrationTools } from "./run-tools-integrations.js";

const owner = { userId: "owner", spaceId: "space" };
function fixture() {
  const readArcFinance = vi.fn().mockResolvedValue({ total: 45 });
  const readArcDiscovery = vi
    .fn()
    .mockResolvedValue({ tokens: [], predictions: null });
  const readArcMarket = vi
    .fn()
    .mockResolvedValue({ venue: "phoenix", symbol: "SOL", interval: "5m", positions: null, candles: [{ time: 3600, open: 1, close: 1, low: 1, high: 1, volume: null }] });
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
    deps: {
      readArcFinance,
      readArcMarket,
      readArcDiscovery,
      prisma,
      secretStore: {},
    },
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
      [
        "arc_finance",
        "arc_market",
        "arc_discovery",
        "arc_propose",
        "read_finances",
      ].includes(t.name),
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
        properties: { chart: { type: "boolean" } },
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
  for (const args of [
    { limit: 1 },
    { section: "transactions", offset: 2 },
    { section: "transactions", before: "bad" },
    { section: "holdings", offset: -1 },
    { section: "positions", limit: 51 },
    { section: "holdings", wallet: "other" },
  ]) {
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
  expect(await market(query)).toMatchObject({ priceAttached: false, ...query });
  expect(readArcMarket).toHaveBeenCalledWith(
    { prisma: ctx.deps.prisma, secrets: ctx.deps.secretStore },
    { ...owner, email: "owner@example.org", isDeploymentOwner: false },
    "bot",
    query,
  );
  readArcMarket.mockRejectedValueOnce(new Error("sensitive"));
  expect(
    await market({ venue: "spot", symbol: "ETH", interval: "1d" }),
  ).toEqual({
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
    reviewUrl:
      "https://arc.example/agent/review?id=ae6edb1c-e525-47e4-a779-e04c8c494c99",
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
      args: { draft: terms } as ToolCall["args"],
      finish: async (value: unknown) => value,
    } satisfies Pick<ToolCall, "args" | "finish"> as ToolCall);
  for (const extra of [
    { decimals: 9 },
    { transaction: "opaque" },
    { verified: true },
  ])
    expect(await invoke({ ...draft, ...extra })).toHaveProperty("error");
  expect(propose).not.toHaveBeenCalled();
  await invoke(draft);
  expect(propose).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining(owner),
    "bot",
    draft,
  );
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
      args: { draft: { ...draft, ...changes } } as ToolCall["args"],
      finish: async (value: unknown) => value,
    } satisfies Pick<ToolCall, "args" | "finish"> as ToolCall);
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

it("publishes validated price and chart views without changing the Arc query", async () => {
  const { ctx, market, readArcMarket } = fixture();
  const db = await import("@saygoru/db");
  const persist = vi.spyOn(db, "createThreadMessageInTransaction").mockResolvedValue({ id: "message" } as never);
  const append = vi.spyOn(db, "appendEventInTransaction").mockResolvedValue({ seq: 1 } as never);
  Object.assign(ctx.deps.prisma, { $transaction: (fn: (tx: object) => unknown) => fn({}) });
  Object.assign(ctx.deps, { events: { notify: vi.fn().mockResolvedValue(undefined) } });
  try {
    const data = {
      ...query,
      positions: [{ side: "long", size: "654.321", entry: 105 }],
      candles: [3600, 7200].map((time) => ({
        time,
        open: 100,
        close: 101,
        high: 102,
        low: 99,
        volume: 3,
      })),
    };
    readArcMarket.mockResolvedValue(data);
    const { MessageBlock } = await import("@saygoru/contracts");
    for (const args of [query, { ...query, chart: false }]) {
      expect(await market(args)).toMatchObject({ priceAttached: true });
      const price = MessageBlock.parse(JSON.parse(JSON.stringify(persist.mock.calls.at(-1)![1].blocks[0])));
      expect(price).toMatchObject({ kind: "chart", arcMarket: query, arcMarketView: "price" });
      expect(JSON.stringify(price)).not.toContain("654.321");
      expect(readArcMarket.mock.calls.at(-1)?.[3]).toEqual(query);
    }
    expect(append.mock.calls.at(-1)?.[1].payload).toMatchObject({ role: "bot", blocks: persist.mock.calls.at(-1)![1].blocks });
    persist.mockClear();
    const spot = { venue: "spot", symbol: "BTC", interval: "5m" };
    readArcMarket.mockResolvedValue({ ...data, ...spot, positions: [] });
    expect(await market(spot)).toMatchObject(spot);
    expect(persist).not.toHaveBeenCalled();
    expect(await market({ ...spot, chart: true })).toMatchObject({ chartAttached: true });
    expect(persist.mock.calls[0]![1].blocks[0]).not.toHaveProperty("arcMarket");
    persist.mockClear();
    const fullWindow = Array.from({ length: 100 }, (_, i) => ({
      time: 1700000000 + i * 300,
      open: 123.45678901,
      close: 124.45678901,
      high: 125.45678901,
      low: 122.45678901,
      volume: 987654321.123456,
    }));
    readArcMarket.mockResolvedValueOnce({ ...data, candles: fullWindow });
    const { toAgentTools } = await import("./pi-runtime-tools.js");
    const { validateToolArguments } = await import("@earendil-works/pi-ai");
    const offered = selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      semanticMemoryEnabled: false,
      trigger: "user",
      groupId: null,
      messagingChannelRun: false,
      arcAccess: true,
      plaidAccess: false,
    });
    const tool = toAgentTools(offered, {
      signal: new AbortController().signal,
      queue: { push: vi.fn() },
      toolCallBudget: { count: 0, exceeded: false, limit: 0, inFlight: 0 },
      request: {
        executeTool(name: string, args: Record<string, unknown>) {
          expect(name).toBe("arc_market");
          return market(args);
        },
      },
    } as unknown as Parameters<typeof toAgentTools>[1]).find(
      (t) => t.name === "arc_market",
    )!;
    const args = validateToolArguments(tool, {
      type: "toolCall",
      id: "chart-test",
      name: tool.name,
      arguments: { ...query, chart: true },
    });
    const receipt = await tool.execute("chart-test", args);
    expect(receipt.details).toMatchObject({ chartAttached: true });
    expect(receipt.content[0]).toMatchObject({
      text: expect.stringContaining('"chartAttached":true'),
    });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(readArcMarket.mock.calls.at(-1)?.[3]).toEqual(query);
    const block = MessageBlock.parse(
      JSON.parse(JSON.stringify(persist.mock.calls[0]![1].blocks[0])),
    );
    expect(block).toMatchObject({ arcMarket: query, arcMarketView: "chart" });
    if (block.kind !== "chart") throw new Error("Expected a chart");
    expect(JSON.stringify(block)).not.toContain("654.321");
    const { buildPlotParts } = await import("./plot-tool.js");
    const { JSDOM } = await import("jsdom");
    const plot = buildPlotParts(
      block.spec as never,
      block.data,
      new JSDOM("").window.document,
    );
    expect(plot.svg.outerHTML).not.toContain("NaN");
    expect(plot.svg.querySelectorAll('g[aria-label="rule"] line').length).toBe(
      200,
    );
  } finally {
    persist.mockRestore();
    append.mockRestore();
  }
});

it("reports rate limits without leaking the provider error", async () => {
  const { market, readArcMarket } = fixture();
  readArcMarket.mockRejectedValueOnce(
    Object.assign(new ArcRequestError("rate"), { message: "private" }),
  );
  expect(await market(query)).toEqual({
    error: "Arc market unavailable. Rate limited (429). Wait before retrying.",
  });
});

it("supports scoped reads and unsigned drafts on private schedules", async () => {
  const { ctx, invoke, discovery, market } = fixture();
  Object.assign(ctx.run, {
    trigger: "routine",
    routineId: "r",
  });
  ctx.source.ownerStartedRun = false;
  const lookup = vi.fn().mockResolvedValue({ watch: null });
  Object.assign(ctx.deps.prisma, { routine: { findFirst: lookup } });
  expect(await arcAvailable(ctx)).toBe(true);
  const listed = selectBuiltinToolsForRun({
    graphicalToolsAllowed: false,
    semanticMemoryEnabled: false,
    trigger: "routine",
    groupId: null,
    messagingChannelRun: false,
    arcAccess: "scheduled",
  });
  expect(listed.map((t) => t.name).filter((n) => n.startsWith("arc_"))).toEqual(
    ["arc_finance", "arc_market", "arc_discovery", "arc_propose"],
  );
  expect(await invoke()).toEqual({ total: 45 });
  expect(await discovery()).toHaveProperty("tokens");
  expect(
    await market({ venue: "phoenix", symbol: "SOL", interval: "5m" }),
  ).toHaveProperty("candles");
  const propose = vi.fn().mockResolvedValue({ status: "draft" });
  ctx.deps.proposeArc = propose;
  const draft = () =>
    integrationTools.arc_propose!(ctx, {
      args: {
        draft: {
          kind: "prediction",
          requestId: "f6dd1880-ce73-4820-bcab-b05504cffedf",
          marketId: "market",
          outcome: "no",
          amountUsd: "4.50",
        },
      },
      finish: async (value: unknown) => value,
    } as unknown as ToolCall);
  expect(await draft()).toEqual({ status: "draft" });
  expect(lookup).toHaveBeenCalledWith({
    where: { ...owner, id: "r", botId: "bot" },
    select: { watch: true },
  });
  lookup.mockResolvedValue({ watch: {} });
  expect(await draft()).toHaveProperty("error");
  lookup.mockResolvedValue(null);
  expect(await arcAvailable(ctx)).toBe(false);
  expect(await invoke()).toHaveProperty("error");
  lookup.mockResolvedValue({ watch: null });
  Object.assign(ctx.thread, { groupId: "group" });
  expect(await draft()).toHaveProperty("error");
  Object.assign(ctx.thread, { groupId: null });
  Object.assign(ctx.run, { routineId: null });
  expect(await draft()).toHaveProperty("error");
  expect(propose).toHaveBeenCalledTimes(1);
});

// Unmodified marketReader output from Arc f6b28d5, public Phoenix REST only;
// the trader fetch was blocked locally, so positions is unavailable, not flat.
it("preserves Arc public SOL wire data through parsing and agent tool text formatting", async () => {
  const wire = JSON.parse(readFileSync(new URL("./fixtures/arc-phoenix-sol.json", import.meta.url), "utf8"));
  const { serializeToolResult } = await import("./pi-runtime-tools.js");
  const clock = vi.spyOn(Date, "now").mockReturnValue(wire.book.fetchedAtMs);
  try {
    const parsed = arcMarket.parse(wire);
    expect(parsed).toEqual(wire);
    const { market, readArcMarket } = fixture();
    readArcMarket.mockResolvedValueOnce(parsed);
    const args = { venue: wire.venue, symbol: wire.symbol, interval: wire.interval };
    const text = serializeToolResult(await market(args), "current", "arc_market", args);
    expect(text).toContain(`"stats":${JSON.stringify(wire.stats)}`);
    expect(text).toContain(`"book":${JSON.stringify(wire.book)}`);
    clock.mockReturnValue(Math.max(wire.stats.updatedAtMs, wire.book.fetchedAtMs) + 300_001);
    readArcMarket.mockResolvedValueOnce(parsed);
    expect(await market(args)).toMatchObject({ stats: null, book: null });
    clock.mockReturnValue(wire.book.fetchedAtMs);
    readArcMarket.mockResolvedValueOnce({ ...parsed, stats: { ...parsed.stats, updatedAtMs: wire.book.fetchedAtMs + 1 } });
    expect(await market(args)).toMatchObject({ stats: null, book: wire.book });
  } finally {
    clock.mockRestore();
  }
});
