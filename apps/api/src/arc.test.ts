import { createHash, randomUUID } from "node:crypto";
import { EncryptedSecretStore } from "@saygoru/adapters";
import type { PrismaClient } from "@saygoru/db";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { arcExecutorHandlers, mountArcRoutes, proposeArc, readArcFinance, readArcMarket, readArcDiscovery } from "./arc.js";

const origin = "https://arc.example";
const secret = "x".repeat(32);
const enabled = { ARC_ORIGIN: origin, ARC_PAIR_SECRET: secret };
const actor = {
  userId: "u",
  spaceId: "s",
  email: "u@example.com",
  isDeploymentOwner: false,
};
const id = randomUUID();
const scopes = ["wallet:read", "swap:propose"];
const token = "arc_agent_private";
const apiKey = `arc_agent_${"x".repeat(43)}`;
const expiresAt = new Date(Date.now() + 3600000).toISOString();
const grant = { token, expiresAt, agentId: "a", scopes };

type Row = {
  id: string;
  kind: string;
  spaceId: string;
  userId: string;
  ciphertext: string;
};
function fixture(env: NodeJS.ProcessEnv = enabled) {
  let row: Row | undefined;
  const matches = (where: Partial<Row>) =>
    row && Object.entries(where).every(([key, value]) => row?.[key as keyof Row] === value);
  const prisma = {
    bot: {
      findFirst: async ({ where }: { where: Row }) =>
        where.userId === "u" && where.spaceId === "s" && ["a", "b"].includes(where.id)
          ? { name: "Ada" }
          : null,
    },
    secret: {
      findFirst: async ({ where }: { where: Row }) => (matches(where) ? row : null),
      createMany: async ({ data }: { data: Row[] }) => {
        if (row) return { count: 0 };
        row = data[0];
        return { count: 1 };
      },
      updateMany: async ({ where, data }: { where: Row; data: Partial<Row> }) => {
        if (!row || !matches(where)) return { count: 0 };
        row = { ...row, ...data };
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: Row }) => {
        if (!matches(where)) return { count: 0 };
        row = undefined;
        return { count: 1 };
      },
    },
  } as unknown as PrismaClient;
  const app = new Hono();
  const remote = vi.fn<typeof fetch>();
  const sessionActor = vi.fn(async (): Promise<typeof actor | null> => actor);
  const secrets = new EncryptedSecretStore("test-only");
  mountArcRoutes(app, { prisma, secrets, sessionActor, trustedOrigin: () => false }, env, remote);
  const call = async (action = "", body: unknown = {}, agentId = "a") =>
    app.request(
      `/api/arc/${agentId}${action}`,
      action
        ? {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
  async function start(requested = scopes) {
    remote.mockResolvedValueOnce(Response.json({ id }));
    const response = await call("/start", { scopes: requested });
    expect(await response.json()).toEqual({
      id,
      url: `${env.ARC_ORIGIN}/agent/connect?id=${id}`,
    });
  }
  async function authorize(source: string, requested = scopes) {
    if (source === "settings") {
      remote.mockResolvedValueOnce(Response.json({ agentId: "saygoru", scopes: requested, expiresAt }));
      expect((await call("/connect", { apiKey })).status).toBe(200);
      return apiKey;
    }
    await start(requested);
    remote.mockResolvedValueOnce(Response.json({ ...grant, scopes: requested }));
    expect((await call("/poll", { id })).status).toBe(200);
    return token;
  }
  return {
    authorize,
    app,
    deps: { prisma, secrets },
    call,
    remote,
    start,
    sessionActor,
    stored: () => row,
  };
}

it.each([
  { ARC_ORIGIN: "" },
  { ...enabled, ARC_ORIGIN: "http://arc.example" },
  { ...enabled, ARC_PAIR_SECRET: secret.slice(1) },
  { ...enabled, ARC_ORIGIN: "https://arc.example/path" },
])("disables explicitly blank or unsafe config", async (env) => {
  const { call, remote } = fixture(env);
  expect(await (await call()).json()).toEqual({
    enabled: false,
    connected: false,
    scopes: [],
  });
  expect((await call("/start", { scopes })).status).toBe(503);
  expect(remote).not.toHaveBeenCalled();
});

it("requires an authenticated owner in the correct space and valid distinct scopes", async () => {
  const { call, sessionActor, remote } = fixture();
  sessionActor
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...actor, userId: "x" })
    .mockResolvedValueOnce({ ...actor, spaceId: "other" });
  expect((await call()).status).toBe(401);
  expect((await call("/start", { scopes })).status).toBe(404);
  expect((await call()).status).toBe(404);
  for (const invalid of [[], ["wallet:write"], [...scopes, ...scopes]])
    expect((await call("/start", { scopes: invalid })).status).toBe(400);
  expect(remote).not.toHaveBeenCalled();
});

it("binds a pending pair to its bot and id, and reports denial", async () => {
  const { call, remote, start, stored } = fixture({
    ...enabled,
    ARC_ORIGIN: "http://localhost:3000",
  });
  await start();
  expect(JSON.stringify(stored())).not.toContain(id);
  expect((await call("/poll", { id }, "b")).status).toBe(404);
  expect((await call("/poll", { id: randomUUID() })).status).toBe(404);
  expect(remote).toHaveBeenCalledTimes(1);
  remote.mockResolvedValueOnce(new Response(null, { status: 410 }));
  expect((await call("/poll", { id })).status).toBe(410);
});

it("does not adopt a mismatched, malformed or expired grant", async () => {
  const { call, start, remote, stored } = fixture();
  await start();
  const initial = stored();
  for (const invalid of [
    { agentId: "b" },
    { scopes: ["wallet:read", "transfer:propose"] },
    { token: "bad" },
    { expiresAt: new Date(0).toISOString() },
  ]) {
    remote.mockResolvedValueOnce(Response.json({ ...grant, ...invalid }));
    const response = await call("/poll", { id });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(token);
    expect(stored()).toEqual(initial);
  }
});

it("redeems a paired grant without a scheduled expiry and still checks revocation", async () => {
  const { call, start, remote, stored } = fixture();
  await start();
  const issued = { ...grant, expiresAt: "9999-12-31T23:59:59.999Z" };
  remote
    .mockResolvedValueOnce(Response.json(issued))
    .mockResolvedValueOnce(Response.json(issued))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await (await call("/poll", { id })).json()).toEqual({ connected: true });
  expect(await (await call()).json()).toMatchObject({ connected: true, expiresAt: null });
  expect(await (await call()).json()).toMatchObject({ connected: false });
  expect(stored()).toBeUndefined();
});

it("uses only encrypted private storage, checks live status and retries failed revocation", async () => {
  const { call, start, remote, stored } = fixture();
  await start();
  remote
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json(grant))
    .mockResolvedValueOnce(Response.json(grant))
    .mockResolvedValueOnce(new Response(token, { status: 500 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await (await call("/poll", { id })).json()).toEqual({
    connected: false,
  });
  expect(await (await call("/poll", { id })).json()).toEqual({
    connected: true,
  });
  expect(stored()?.ciphertext).toMatch(/^v2:/);
  expect(JSON.stringify(stored())).not.toContain(token);
  const response = await call();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    enabled: true,
    connected: true,
    reviewOrigin: origin,
    scopes,
    expiresAt,
  });
  expect((await call("/disconnect")).status).toBe(502);
  expect(stored()).toBeDefined();
  expect(await (await call("/disconnect")).json()).toEqual({
    connected: false,
  });
  expect(stored()).toBeUndefined();
  const requests = [
    ["pair", { agentId: "a", scopes, agentName: "Ada" }],
    ["pair/poll", { id }],
    ["pair/poll", { id }],
    ["session", { action: "status" }],
    ["session", { action: "revoke" }],
    ["session", { action: "revoke" }],
  ] as const;
  for (const [i, [path, body]] of requests.entries())
    expect(remote).toHaveBeenNthCalledWith(
      i + 1,
      `${origin}/api/agent/${path}`,
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        body: JSON.stringify(body),
        headers: expect.objectContaining({
          authorization: `Bearer ${path === "session" ? token : secret}`,
        }),
      }),
    );
});

it("clears revoked credentials on status", async () => {
  const { call, start, remote, stored } = fixture();
  await start();
  remote
    .mockResolvedValueOnce(Response.json(grant))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await call("/poll", { id });
  expect(await (await call()).json()).toEqual({
    enabled: true,
    reviewOrigin: origin,
    connected: false,
    scopes: [],
  });
  expect(stored()).toBeUndefined();
});

it("requires explicit finance permission, not wallet or draft access", async () => {
  const { deps, start, remote, call } = fixture();
  await start();
  remote.mockResolvedValueOnce(Response.json(grant));
  expect((await call("/poll", { id })).status).toBe(200);
  await expect(readArcFinance(deps, actor, "a", {}, enabled, remote)).rejects.toThrow("unavailable");
  expect(remote).toHaveBeenCalledTimes(2);
});
it.each(["pair", "settings"])("[%s] reads only the approved agent, strips extra fields and distinguishes partial and complete valuations", async (source) => {
  const { deps, authorize, remote } = fixture();
  const requested = ["finance:read"];
  const bearer = await authorize(source, requested);
  const read = () => readArcFinance(deps, actor, "a", {}, enabled, remote);
  await expect(readArcFinance(deps, actor, "b", {}, enabled, remote)).rejects.toThrow("unavailable");
  const row = { mint: "1".repeat(32), symbol: "SOL", amount: "0.25", usd: 25 };
  const data = {
    asOf: new Date().toISOString(),
    truncated: [],
    holdings: [row, { ...row, mint: "2".repeat(32), usd: 75 }],
    transactions: null,
    positions: [],
    token,
  };
  remote.mockResolvedValueOnce(Response.json(data));
  const result = await read();
  expect(remote).toHaveBeenLastCalledWith(
    `${origin}/api/agent/finance`,
    expect.objectContaining({
      method: "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${bearer}` },
    }),
  );
  expect(result.spotValueUsd).toBe(100);
  expect(result.holdings?.[0]?.percentOfPriced).toBe(75);
  expect(JSON.stringify(result)).not.toContain(token);
  remote.mockResolvedValueOnce(Response.json({ ...data, holdings: [row, { ...row, usd: null }] }));
  expect(await read()).toMatchObject({
    spotValueUsd: null,
    pricedSubtotalUsd: 25,
  });
  remote.mockResolvedValueOnce(Response.json({ ...data, truncated: ["holdings"] }));
  expect((await read()).spotValueUsd).toBeNull();
  const page = { section: "holdings", offset: 2, limit: 1 } as const;
  remote.mockResolvedValueOnce(Response.json({ ...data, positions: null, holdings: [{ ...row, isNative: true }] }));
  const last = await readArcFinance(deps, actor, "a", page, enabled, remote);
  expect(last).toMatchObject({ spotValueUsd: null, pricedSubtotalUsd: 25, holdings: [{ isNative: true }] });
  expect(remote).toHaveBeenLastCalledWith(`${origin}/api/agent/finance?section=holdings&limit=1&offset=2`, expect.objectContaining({ method: "GET" }));
  const positions = [
    { kind: "prediction", marketId: "m", side: "no", size: "1.25", claimable: true, valueUsd: 5, pnlAfterFeesUsd: -1, profitIfCorrectUsd: 2 },
    { kind: "earn", receiptMint: row.mint, shares: "0.5", underlying: row, totalApyBps: 441, earningsUsd: null },
    { kind: "borrow", vaultId: 7, liquidated: false, collateral: row, debt: row, healthFactor: 1.5, health: "Good", ltvBps: 5000 },
  ];
  const positionPage = { ...data, holdings: null, unavailablePositions: ["phoenix"], positions };
  remote.mockResolvedValueOnce(Response.json({ ...positionPage, positions: positions.map(p => ({ ...p, owner: token })) }));
  const account = await readArcFinance(deps, actor, "a", { section: "positions" }, enabled, remote);
  expect(account.positions).toEqual(positions);
  expect(account.unavailablePositions).toEqual(["phoenix"]);
  const perp = { kind: "phoenix", market: "SOL", side: "long", size: "1", entryPriceUsd: 100, markPriceUsd: 110,
    unrealizedPnlUsd: 9.79, grossPnlUsd: 10, openingFeeUsd: 0.1, closingFeeUsd: 0.11, totalFeesUsd: 0.21,
    pnlPercent: 9.79, unsettledFundingUsd: -1, subaccountIndex: 0, marginType: "cross", leverage: 2,
    liquidationPriceUsd: null, takeProfitPriceUsd: 130, stopLossPriceUsd: 90 };
  remote.mockResolvedValueOnce(Response.json({ ...data, holdings: null, positions: [perp], openOrders: [], openOrdersTruncated: false }));
  expect(await readArcFinance(deps, actor, "a", { section: "positions" }, enabled, remote))
    .toMatchObject({ positions: [perp], openOrders: [], openOrdersTruncated: false });
  expect(account.spotValueUsd).toBeNull();
  remote.mockResolvedValueOnce(Response.json({ ...positionPage, positions: [{ ...positions[2], debt: { ...row, amount: "-1" } }] }));
  await expect(read()).rejects.toThrow();
  const before = "3".repeat(88);
  const next = { transactions: { section: "transactions", before, limit: 1 } };
  remote.mockResolvedValueOnce(Response.json({ ...data, holdings: null, positions: null, truncated: ["transactions"], next,
    transactions: [{ signature: before, timestamp: 123, kind: "TRANSFER" }] }));
  expect((await readArcFinance(deps, actor, "a", { section: "transactions", limit: 1 }, enabled, remote)).next).toEqual(next);
  remote.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(read()).rejects.toThrow("unavailable");
});
it.each(["pair", "settings"])("[%s] gates market refreshes and rejects mismatched markets and revoked sessions", async (source) => {
  const { app, remote, authorize } = fixture();
  const path = "/api/arc/a/market?venue=spot&symbol=SOL&interval=1h";
  expect((await app.request(`${path}&symbol=BTC`)).status).toBe(400);
  expect((await app.request(path)).status).toBe(503);
  const scopes = ["finance:read"];
  await authorize(source, scopes);
  const data = {
    venue: "spot",
    symbol: "SOL",
    interval: "1h",
    positions: [],
    candles: [{ time: 3600, open: 100, high: 130, low: 99, close: 125, volume: null }],
    token,
  };
  remote
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ ...data, symbol: "ETH" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const result = await (await app.request(path)).json();
  expect(result).toMatchObject({
    summary: { stale: true, windowChangePercent: 25, baseVolume: null },
  });
  expect(JSON.stringify(result)).not.toContain(token);
  expect((await app.request(path)).status).toBe(503);
  expect((await app.request(path)).status).toBe(503);
});

it.each(["pair", "settings"])("[%s] creates scoped drafts, accepts idempotent retries and only links live permitted drafts to configured Arc", async (source) => {
  const { app, remote, authorize, deps } = fixture();
  const bearer = await authorize(source);
  remote.mockClear();
  const draft = {
    kind: "swap" as const,
    requestId: randomUUID(),
    inputMint: "1".repeat(32),
    outputMint: "So11111111111111111111111111111111111111112",
    amount: "0.000000000000000001",
    slippageBps: 50,
  };
  const other = {
    kind: "perp" as const,
    requestId: randomUUID(),
    market: "SOL",
    side: "long" as const,
    sizeUsd: "5",
  };
  const create = () => proposeArc(deps, actor, "a", draft, enabled, remote);
  await expect(proposeArc(deps, actor, "a", other, enabled, remote)).rejects.toThrow();
  await expect(proposeArc(deps, actor, "b", draft, enabled, remote)).rejects.toThrow();
  await expect(
    proposeArc(deps, actor, "a", { ...draft, amount: "0" }, enabled, remote),
  ).rejects.toThrow();
  await expect(
    proposeArc(deps, actor, "a", { ...draft, outputMint: draft.inputMint }, enabled, remote),
  ).rejects.toThrow();
  expect(remote).not.toHaveBeenCalled();
  const receipt = {
    id: randomUUID(),
    status: "draft",
    expiresAt,
    executionEnabled: false,
  };
  for (const status of [201, 200]) {
    remote.mockResolvedValueOnce(Response.json({ ...receipt, token, reviewUrl: "https://evil.example" }, { status }));
    expect(await create()).toEqual({
      ...receipt,
      reviewUrl: `${origin}/agent/review?id=${receipt.id}`,
    });
    expect(remote).toHaveBeenLastCalledWith(
      `${origin}/api/agent/proposals`,
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(draft),
      }),
    );
  }
  remote.mockResolvedValueOnce(Response.json({ ...receipt, executionEnabled: true }));
  await expect(create()).rejects.toThrow();
  const item = { id: receipt.id, draft, expiresAt };
  remote.mockResolvedValueOnce(
    Response.json({
      reviewed: [
        { ...item, decision: "receipt", reviewUrl: "https://evil.example", token },
        { ...item, decision: "reject", draft: other },
        { ...item, decision: "reject", expiresAt: new Date(0).toISOString() },
      ],
      proposals: [
        { ...item, reviewUrl: "https://evil.example", token },
        { ...item, draft: other },
        { ...item, expiresAt: new Date(0).toISOString() },
      ],
    }),
  );
  const list = await app.request("/api/arc/a/proposals");
  expect(list.headers.get("cache-control")).toBe("no-store");
  expect(await list.json()).toEqual({
    reviewed: [{ ...item, decision: "receipt" }],
    proposals: [{ ...item, reviewUrl: `${origin}/agent/review?id=${item.id}` }],
  });
  expect(remote).toHaveBeenLastCalledWith(
    `${origin}/api/agent/proposals`,
    expect.objectContaining({
      method: "GET",
      headers: { authorization: `Bearer ${bearer}` },
    }),
  );
  remote.mockResolvedValueOnce(Response.json({ proposals: [{ ...item, id: "bad&id=evil" }] }));
  expect((await app.request("/api/arc/a/proposals")).status).toBe(503);
});

it("requires finance:read on the owner's agent for discovery", async () => {
  const { app, start, call, remote, sessionActor } = fixture();
  const path = "/api/arc/a/discovery";
  await start();
  remote.mockResolvedValueOnce(Response.json(grant));
  await call("/poll", { id });
  remote.mockClear();
  sessionActor.mockResolvedValueOnce(null);
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request(path, { headers: { origin: "https://other.example" } })).status).toBe(
    403,
  );
  expect((await app.request(path)).status).toBe(503);
  expect(remote).not.toHaveBeenCalled();
});

it.each(["pair", "settings"])("[%s] reads only bounded, validated discovery data from Arc", async (source) => {
  const { app, authorize, remote, sessionActor } = fixture();
  const path = "/api/arc/a/discovery";
  const scopes = ["finance:read"];
  await authorize(source, scopes);
  remote.mockClear();
  sessionActor.mockResolvedValueOnce({ ...actor, userId: "other" });
  expect((await app.request(path)).status).toBe(503);
  expect((await app.request("/api/arc/b/discovery")).status).toBe(503);
  expect(remote).not.toHaveBeenCalled();
  const coin = {
    symbol: "SOL",
    mint: "So11111111111111111111111111111111111111112",
    priceUsd: null,
  };
  const prediction = { title: "Example?", marketId: "m", yesPrice: 0.5, noPrice: 0.52, yesBid: 0.48, signalScore: 72 };
  const data = {
    tokens: Array(30).fill(coin),
    earn: [{ receiptMint: coin.mint, mint: coin.mint, symbol: "SOL", totalApyBps: 441 }],
    borrow: [{ vaultId: 1, collateralMint: coin.mint, collateralSymbol: "SOL", debtMint: coin.mint, borrowRateBps: 300 }],
    predictions: [prediction, { ...prediction, yesPrice: null }],
  };
  remote.mockResolvedValueOnce(Response.json({ ...data, token }));
  const response = await app.request(path);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(data);
  expect(remote).toHaveBeenCalledWith(
    `${origin}/api/agent/discovery`,
    expect.objectContaining({ method: "GET" }),
  );
  for (const bad of [
    { tokens: Array(31).fill(coin) },
    { predictions: Array(31).fill(prediction) },
    { earn: Array(31).fill(data.earn[0]) },
    { predictions: [{ ...prediction, noPrice: 1.1 }] },
    { predictions: [{ ...prediction, yesPrice: -0.1 }] },
    { predictions: [{ ...prediction, yesPrice: 1.1 }] },
  ]) {
    remote.mockResolvedValueOnce(Response.json({ ...data, ...bad }));
    expect((await app.request(path)).status).toBe(503);
  }
  const empty = { tokens: null, predictions: null };
  remote.mockResolvedValueOnce(Response.json(empty));
  expect(await (await app.request(path)).json()).toEqual(empty);
});

it("pairs with only ARC_ORIGIN, rotates the encrypted proof and erases it on redemption", async () => {
  const { call, start, remote, stored, deps } = fixture({ ARC_ORIGIN: origin });
  const read = async () => {
    const row = stored()!;
    return JSON.parse(await deps.secrets.load(row.ciphertext, row.id));
  };
  await start();
  const first = (await read()).pollProof;
  await start();
  const { pollProof } = await read();
  expect(pollProof).toMatch(/^[a-f0-9]{64}$/);
  expect(pollProof).not.toBe(first);
  expect(JSON.stringify(stored())).not.toContain(pollProof);
  const init = remote.mock.calls[1]![1]!;
  expect(JSON.stringify(init)).not.toContain(pollProof);
  const headers = new Headers(init.headers);
  expect(headers.has("authorization")).toBe(false);
  expect(headers.get("x-arc-poll-challenge")).toBe(createHash("sha256").update(pollProof).digest("hex"));
  expect((await call("/poll", { id, pollProof })).status).toBe(400);
  expect((await call("/poll", { id }, "b")).status).toBe(404);
  remote.mockResolvedValueOnce(Response.json(grant));
  expect(await (await call("/poll", { id })).json()).toEqual({ connected: true });
  expect(new Headers(remote.mock.calls[2]![1]?.headers).get("authorization")).toBe(`Bearer arc_pair_${pollProof}`);
  expect((await read()).pollProof).toBeUndefined();
});

it("offers Arc on a fresh install without making any request before consent", async () => {
  const { call, remote } = fixture({});
  expect(await (await call()).json()).toMatchObject({ enabled: true, connected: false });
  expect(remote).not.toHaveBeenCalled();
});


it("reloads a full Settings grant for only its local bot and unlinks it locally", async () => {
  const expiresAt = new Date(Date.now() + 365 * 86_400_000).toISOString();
  const { call, deps, stored, remote } = fixture();
  const scopes = ["wallet:read", "finance:read", "transfer:propose", "swap:propose", "perp:propose", "prediction:propose"];
  const info = { agentId: "saygoru", scopes, expiresAt };
  remote.mockResolvedValueOnce(Response.json(info));
  expect(await (await call("/connect", { apiKey })).json()).toEqual({ connected: true });
  expect(stored()?.ciphertext).toMatch(/^v2:/);
  expect(JSON.stringify(stored())).not.toContain(apiKey);
  expect(remote).toHaveBeenCalledWith(`${origin}/api/agent/session`, expect.objectContaining({
    method: "POST", redirect: "error", body: JSON.stringify({ action: "status" }),
    headers: expect.objectContaining({ authorization: `Bearer ${apiKey}` }),
  }));
  const fresh = new Hono();
  mountArcRoutes(fresh, { ...deps, secrets: new EncryptedSecretStore("test-only"),
    sessionActor: async () => actor, trustedOrigin: () => false }, enabled, remote);
  expect(await (await fresh.request("/api/arc/b")).json()).toMatchObject({ connected: false });
  remote.mockResolvedValueOnce(Response.json(info));
  expect(await (await fresh.request("/api/arc/a")).json()).toEqual({ enabled: true, connected: true, scopes, reviewOrigin: origin, expiresAt });
  expect((await call("/disconnect")).status).toBe(200);
  expect(stored()).toBeUndefined();
  expect(remote).toHaveBeenCalledTimes(2);
});

it("rejects unauthorized requests, invalid keys and unusable Settings grants without saving or echoing the key", async () => {
  const { call, stored, sessionActor, remote } = fixture();
  sessionActor.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...actor, spaceId: "other" });
  expect((await call("/connect", { apiKey })).status).toBe(401);
  expect((await call("/connect", { apiKey })).status).toBe(404);
  expect((await call("/connect", { apiKey, scopes })).status).toBe(400);
  expect((await call("/connect", { apiKey: "bad" })).status).toBe(400);
  expect(remote).not.toHaveBeenCalled();
  for (const [status, upstream] of [
    [401, new Response(apiKey, { status: 401 })], [403, new Response(null, { status: 403 })],
    [429, new Response(null, { status: 429 })], [502, new Response(apiKey)],
    [422, Response.json({ agentId: "a", scopes, expiresAt })],
    [422, Response.json({ agentId: "saygoru", scopes, expiresAt: "9999-12-31T23:59:59.999Z" })],
    [422, Response.json({ agentId: "saygoru", scopes, expiresAt: new Date(0).toISOString() })],
    [502, Response.json({ agentId: "saygoru", expiresAt, scopes: ["wallet:write"] })],
  ] as const) {
    remote.mockResolvedValueOnce(upstream);
    const res = await call("/connect", { apiKey });
    expect(res.status).toBe(status);
    expect(await res.text()).not.toContain(apiKey);
    expect(stored()).toBeUndefined();
  }
});

it("reads isolated performance and enriched statement fields without accepting provider extras", async () => {
  const { deps, authorize, remote } = fixture();
  await authorize("settings", ["finance:read"]);
  const empty = { asOf: new Date().toISOString(), truncated: [], holdings: null, transactions: null, positions: null };
  const page = { section: "performance" } as const;
  const performance = {
    trading: null,
    account: { status: "ready", estimated: true, startAt: 1, endAt: 86400001, missing: [], pnlUsd: 1, percent: 20 },
    valuation: { asOf: 86400001, netUsd: 6, components: ["wallet", "earn", "borrow", "perps", "predictions", "limit-orders"]
      .map(id => ({ id, asOf: 86400001, netUsd: 1 })) },
  };
  remote.mockResolvedValueOnce(Response.json({ ...empty, performance: { ...performance, token } }));
  const result = await readArcFinance(deps, actor, "a", page, enabled, remote);
  expect(result.performance).toEqual(performance);
  expect(remote).toHaveBeenLastCalledWith(`${origin}/api/agent/finance?section=performance`, expect.objectContaining({ method: "GET" }));
  await expect(readArcFinance(deps, actor, "a", { ...page, limit: 1 }, enabled, remote)).rejects.toThrow();
  remote.mockResolvedValueOnce(Response.json({ ...empty, performance }));
  await expect(readArcFinance(deps, actor, "a", {}, enabled, remote)).rejects.toThrow();
  const mint = "1".repeat(32);
  const holdings = [{ mint, symbol: "USD", amount: "2", usd: 2, name: "Dollar", priceUsd: 1, decimals: 6,
    marketChange24h: { price: 1, percent: -1, updatedAt: 1 }, verified: true, visible: true }];
  const transactions = [{ signature: "2".repeat(88), timestamp: 123, kind: "TRANSFER", activity: "send", status: "confirmed",
    feeSol: 0.001, transfers: [{ mint, symbol: "USD", direction: "out", amount: 1, usdValue: 1 }] }];
  remote.mockResolvedValueOnce(Response.json({ ...empty, holdings, transactions: [{ ...transactions[0], description: token }] }));
  const overview = await readArcFinance(deps, actor, "a", {}, enabled, remote);
  expect(overview.holdings).toMatchObject(holdings);
  expect(overview.transactions).toEqual(transactions);
});

it("accepts missing Phoenix overlays, but rejects invalid market history and missing spot positions", async () => {
  const { app, remote, authorize } = fixture();
  await authorize("pair", ["finance:read"]);
  const path = "/api/arc/a/market?venue=phoenix&symbol=SOL&interval=1h";
  const candle = { time: 3600, open: 100, high: 130, low: 99, close: 125, volume: null };
  const data = { venue: "phoenix", symbol: "SOL", interval: "1h", positions: null, candles: [candle] };
  remote.mockResolvedValueOnce(Response.json(data));
  expect(await (await app.request(path)).json()).toMatchObject({ ...data, summary: { latestCloseUsd: 125 } });
  const positions = [{ side: "short", size: "1", entry: 120, markPriceUsd: 125, totalFeesUsd: 0.245,
    unrealizedPnlUsd: -5.245, unsettledFundingUsd: 0.1, leverage: 3, isolatedMarginUsd: 40 }];
  const openOrders = [{ symbol: "SOL", side: "bid", subaccountIndex: 1, priceUsd: 100,
    sizeRemaining: 1, initialSize: 1, reduceOnly: true, isTrigger: false }];
  remote.mockResolvedValueOnce(Response.json({ ...data, positions, openOrders }));
  expect(await (await app.request(path)).json()).toMatchObject({ positions, openOrders });
  const stats = { updatedAtMs: 1700000000000, markPriceUsd: 125, funding1hPercent: -0.01,
    funding8hPercent: -0.08, fundingAnnualizedPercent: -87.6, openInterestBase: 0, openInterestUsd: 0 };
  const book = { slot: 9, fetchedAtMs: 1700000000001, bestBidUsd: 124, bestAskUsd: null,
    midUsd: null, spreadUsd: null, spreadBps: null, bids: [[124, 1]], asks: [], sell20SolEstimate: null };
  for (const overlay of [{ stats, book: null }, { stats: null, book }, { stats: null, book: null }]) {
    remote.mockResolvedValueOnce(Response.json({ ...data, ...overlay,
      book: overlay.book && { ...overlay.book, secret: token } }));
    const result = await (await app.request(path)).json();
    expect(result.stats).toEqual(overlay.stats);
    expect(result.book).toEqual(overlay.book);
  }
  remote.mockResolvedValueOnce(Response.json({ ...data, venue: "spot", positions: [], stats, book }));
  expect((await app.request(path.replace("phoenix", "spot"))).status).toBe(503);
  for (const candles of [[], [candle, candle], [{ ...candle, high: 110 }], [{ ...candle, time: Date.now() }]]) {
    remote.mockResolvedValueOnce(Response.json({ ...data, candles }));
    expect((await app.request(path)).status).toBe(503);
  }
  remote.mockResolvedValueOnce(Response.json({ ...data, venue: "spot" }));
  expect((await app.request(path.replace("phoenix", "spot"))).status).toBe(503);
});

it("bounds transient read retries, preserves the deadline and never retries writes or denials", async () => {
  const { authorize, remote, deps } = fixture();
  await authorize("pair", ["finance:read", "swap:propose"]);
  remote.mockClear();
  const read = () => readArcFinance(deps, actor, "a", {}, enabled, remote);
  for (const [status, reason] of [[401, "auth"], [403, "forbidden"], [429, "rate"]] as const) {
    remote.mockResolvedValueOnce(new Response(null, { status }));
    await expect(read()).rejects.toMatchObject({ reason });
    expect(remote).toHaveBeenCalledTimes(1);
    remote.mockClear();
  }
  remote.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  await expect(read()).rejects.toMatchObject({ reason: "service" });
  expect(remote).toHaveBeenCalledTimes(2);
  expect(remote.mock.calls[0]?.[1]?.signal).toBe(remote.mock.calls[1]?.[1]?.signal);
  remote.mockClear();
  remote.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(proposeArc(deps, actor, "a", {
    kind: "swap", requestId: randomUUID(), inputMint: "1".repeat(32),
    outputMint: "So11111111111111111111111111111111111111112", amount: "1", slippageBps: 50,
  }, enabled, remote)).rejects.toMatchObject({ reason: "service" });
  expect(remote).toHaveBeenCalledTimes(1);
});

it("provides all four Arc operations to both run executors", () => {
  expect(arcExecutorHandlers).toMatchObject({ proposeArc, readArcFinance, readArcMarket, readArcDiscovery });
});
