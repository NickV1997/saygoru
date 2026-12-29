import { z } from "zod";

const scope = z.enum([
  "wallet:read",
  "finance:read",
  "transfer:propose",
  "swap:propose",
  "perp:propose",
  "prediction:propose",
]);
const scopes = z
  .array(scope)
  .min(1)
  .max(scope.options.length)
  .refine((values) => new Set(values).size === values.length);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const pair = z.object({ id: z.string().uuid().toLowerCase() });
const grant = z.object({
  agentId: identifier,
  scopes,
  expiresAt: z.string().datetime({ offset: true }),
});
const session = grant.extend({
  token: z
    .string()
    .regex(/^arc_agent_[A-Za-z0-9._~-]+$/)
    .max(4096),
});
const apiKey = z.string().length(53).regex(/^arc_agent_[A-Za-z0-9_-]{43}$/);
const settingsAgentId = "saygoru" as const;
const pairedBinding = pair.extend({
  pollProof: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  origin: z.string(),
  scopes,
  session: session.optional(),
});

const binding = z.union([
  z.object({
    source: z.literal("settings"),
    origin: z.string(),
    scopes,
    session: grant.extend({ agentId: z.literal(settingsAgentId), token: apiKey }),
  }).strict(),
  pairedBinding.strict(),
]);

const actions = {
  connect: z.object({ apiKey }).strict(),
  status: z.object({}).strict(),
  start: z.object({ scopes }).strict(),
  poll: pair.strict(),
  disconnect: z.object({}).strict(),
};

export const arcSchemas = {
  settingsAgentId,
  actions,
  identifier,
  binding,
  grant,
  pair,
  session,
};
export type ArcBinding = z.infer<typeof binding>;
export type ArcGrant = z.infer<typeof grant>;

const decimal = z
  .string()
  .max(280)
  .regex(/^\d+(?:\.\d+)?$/);
const label = z.string().regex(/^[a-zA-Z0-9._:$-]{1,64}$/);
const financeSection = z.enum(["holdings", "transactions", "positions"]);
const signature = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
export const ArcFinanceInput = z.strictObject({
  section: financeSection.or(z.literal("performance")).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  offset: z.number().int().min(0).max(999999).optional(),
  before: signature.optional(),
}).refine(({ section, limit, offset, before }) =>
  !section || section === "performance" ? limit === undefined && offset === undefined && before === undefined
    : section === "transactions" ? offset === undefined : before === undefined,
);
export type ArcFinanceInput = z.infer<typeof ArcFinanceInput>;

const optionalMetric = z.number().nullish();
const phoenixMetrics = {
  entryPriceUsd: optionalMetric, markPriceUsd: optionalMetric, markUpdatedAt: optionalMetric,
  notionalUsd: optionalMetric, unrealizedPnlUsd: optionalMetric, pnlPercent: optionalMetric,
  grossPnlUsd: optionalMetric, openingFeeUsd: optionalMetric, closingFeeUsd: optionalMetric,
  totalFeesUsd: optionalMetric, unsettledFundingUsd: optionalMetric,
  subaccountIndex: z.number().int().nonnegative().optional(), marginType: z.enum(["cross", "isolated"]).optional(),
  isolatedMarginUsd: optionalMetric, leverage: optionalMetric, liquidationPriceUsd: optionalMetric,
  takeProfitPriceUsd: optionalMetric, stopLossPriceUsd: optionalMetric,
};
const phoenixOrders = {
  openOrders: z.array(z.object({
    symbol: label, subaccountIndex: z.number().int().nonnegative(), side: z.enum(["bid", "ask"]),
    priceUsd: z.number().positive(), sizeRemaining: z.number().positive(), initialSize: z.number().nonnegative(),
    reduceOnly: z.boolean(), isTrigger: z.boolean(),
  })).max(100).nullish(),
  openOrdersTruncated: z.boolean().optional(),
};
const optionalQuote = z.number().min(0).max(1).nullish();
const earnRates = {
  underlyingPerShare: optionalMetric, sharePriceUsd: optionalMetric,
  baseApyBps: optionalMetric, rewardsApyBps: optionalMetric, totalApyBps: optionalMetric,
};
const borrowRates = {
  borrowRateBps: optionalMetric, borrowFeeBps: optionalMetric,
  collateralFactorBps: optionalMetric, liquidationThresholdBps: optionalMetric,
};
const lendAsset = z.object({
  mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  symbol: label.catch("UNKNOWN"),
  amount: decimal,
  usd: z.number().nonnegative().nullable(),
});

const epochMs = z.number().int().nonnegative();
const contribution = z.object({ pnlUsd: z.number().nullable(), updatedAt: epochMs });
const accountComponent = z.enum(["wallet", "earn", "perps", "predictions", "limit-orders", "borrow"]);
const arcPerformance = z.object({
  account: z.object({
    status: z.enum(["ready", "warming", "unavailable"]),
    pnlUsd: z.number().nullable(), percent: z.number().nullable(),
    startAt: epochMs.nullable(), endAt: epochMs.nullable(), estimated: z.boolean(),
    missing: z.array(label).max(16),
  }).refine(a => a.status === "ready"
    ? a.pnlUsd !== null && a.startAt !== null && a.endAt !== null && a.startAt < a.endAt && !a.missing.length
    : a.pnlUsd === null && a.percent === null).nullable(),
  valuation: z.object({
    asOf: epochMs, netUsd: z.number(),
    components: z.array(z.object({ id: accountComponent, netUsd: z.number(), asOf: epochMs })).length(accountComponent.options.length),
  }).refine(v => new Set(v.components.map(c => c.id)).size === v.components.length &&
    v.components.reduce((sum, c) => sum + c.netUsd, 0) === v.netUsd).nullable(),
  trading: z.object({
    perps: contribution, predictions: contribution, updatedAt: epochMs,
    quality: z.enum(["fresh", "partial", "stale"]),
  }).nullable(),
}).refine(p => !p.valuation || p.valuation.asOf === p.account?.endAt);

export const arcSnapshot = z.object({
  ...phoenixOrders,
  performance: arcPerformance.optional(),
  next: z.partialRecord(financeSection, ArcFinanceInput).optional(),
  asOf: z.string().datetime(),
  truncated: z.array(financeSection).max(3),
  holdings: z
    .array(
      z.object({
        mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
        isNative: z.boolean().optional(),
        name: z.string().max(80).regex(/^[\p{L}\p{N} ._:$()%-]+$/u).nullable().catch(null).optional(),
        decimals: z.number().int().min(0).max(255).optional(),
        priceUsd: z.number().positive().nullable().optional(),
        priceAsOf: epochMs.nullable().optional(),
        marketChange24h: z.object({ price: z.number().positive(), percent: z.number().gt(-100), updatedAt: epochMs }).nullable().optional(),
        verified: z.boolean().nullable().optional(),
        visible: z.boolean().optional(),
        symbol: label.catch("UNKNOWN"),
        amount: decimal,
        usd: z.number().nonnegative().nullable(),
      }),
    )
    .max(1000)
    .nullable(),
  transactions: z
    .array(
      z.object({
        signature,
        timestamp: z.number().nullable(),
        kind: label.catch("UNKNOWN"),
        status: z.enum(["confirmed", "failed"]).optional(),
        activity: z.enum(["swap", "send", "receive", "app", "failed"]).optional(),
        slot: z.number().int().nonnegative().nullable().optional(),
        source: label.nullable().catch(null).optional(),
        feeSol: z.number().nonnegative().nullable().optional(),
        counterparty: lendAsset.shape.mint.nullable().optional(),
        phoenixInternal: z.boolean().optional(),
        transfersIncomplete: z.boolean().optional(),
        transfers: z.array(z.object({
          mint: lendAsset.shape.mint, symbol: label.catch("UNKNOWN"), direction: z.enum(["in", "out"]),
          amount: z.number().positive(), usdValue: z.number().nonnegative().nullable(),
        })).max(16).optional(),
      }),
    )
    .max(50)
    .nullable(),
  unavailablePositions: z.array(z.enum(["phoenix", "prediction", "earn", "borrow"])).max(4).optional(),
  positions: z
    .array(z.union([
      z.object({
        ...phoenixMetrics,
        kind: z.literal("phoenix").optional(),
        market: label,
        side: z.enum(["long", "short"]),
        size: decimal,
        unrealizedPnlUsd: z.number().nullable(),
      }),
      z.object({
        kind: z.literal("prediction"),
        marketId: z.string().regex(/^[a-zA-Z0-9._:$-]{1,128}$/),
        side: z.enum(["yes", "no"]),
        size: decimal,
        claimable: z.boolean(),
        title: z.string().max(512).nullish(), eventTitle: z.string().max(512).nullish(),
        marketResult: z.enum(["yes", "no", "cancelled", "canceled"]).nullish(),
        avgPriceUsd: optionalMetric, markPriceUsd: optionalMetric, sellPriceUsd: optionalMetric,
        costUsd: optionalMetric, payoutUsd: optionalMetric, feesPaidUsd: optionalMetric,
        pnlAfterFeesUsd: optionalMetric, pnlAfterFeesPercent: optionalMetric,
        realizedPnlUsd: optionalMetric, profitIfCorrectUsd: optionalMetric,
        valueUsd: z.number().nonnegative().nullable(),
      }),
      z.object({
        kind: z.literal("earn"),
        receiptMint: lendAsset.shape.mint,
        shares: decimal,
        underlying: lendAsset,
        ...earnRates, earningsUnderlying: optionalMetric, earningsUsd: optionalMetric,
      }),
      z.object({
        kind: z.literal("borrow"),
        vaultId: z.number().int().nonnegative(),
        liquidated: z.boolean(),
        collateral: lendAsset,
        debt: lendAsset,
        ...borrowRates, netUsd: optionalMetric, ltvBps: optionalMetric,
        liquidationPriceUsd: optionalMetric, healthFactor: optionalMetric,
        health: z.enum(["Excellent", "Good", "Poor", "Bad"]).nullish(),
      }),
    ]))
    .max(100)
    .nullable(),
});

export const arcDiscovery = z.object({
  earn: z.array(z.object({
    receiptMint: lendAsset.shape.mint, mint: lendAsset.shape.mint, symbol: lendAsset.shape.symbol, ...earnRates,
  })).max(30).nullish(),
  borrow: z.array(z.object({
    vaultId: z.number().int().nonnegative(), collateralMint: lendAsset.shape.mint,
    collateralSymbol: lendAsset.shape.symbol, debtMint: lendAsset.shape.mint, ...borrowRates,
  })).max(30).nullish(),
  tokens: z
    .array(
      z.object({
        symbol: z.string(),
        mint: z.string(),
        priceUsd: z.number().nullable(),
      }),
    )
    .max(30)
    .nullable(),
  predictions: z
    .array(
      z.object({
        title: z.string(),
        marketId: z.string().regex(/^[a-zA-Z0-9._:$-]{1,128}$/).optional(),
        yesPrice: z.number().min(0).max(1).nullable(),
        noPrice: optionalQuote, yesBid: optionalQuote, noBid: optionalQuote, spread: optionalQuote,
        volume24hUsd: optionalMetric, totalVolumeUsd: optionalMetric, endsAt: z.string().nullish(),
        signalScore: z.number().int().min(0).max(100).nullish(),
      }),
    )
    .max(30)
    .nullable(),
});

export const ArcMarketInput = z.strictObject({
  venue: z.enum(["spot", "phoenix"]),
  symbol: z.enum(["SOL", "BTC", "ETH"]),
  interval: z.enum(["5m", "1h", "1d"]),
});
export type ArcMarketInput = z.infer<typeof ArcMarketInput>;
const price = z.number().positive();
// Compact, public market overlay; never relay raw provider metadata to the agent.
const bookLevels = z.array(z.tuple([price, z.number().positive()])).max(10);
const nonnegative = z.number().nonnegative();
const stats = z.object({
  updatedAtMs: z.int().positive(), markPriceUsd: price,
  funding1hPercent: z.number(), funding8hPercent: z.number(), fundingAnnualizedPercent: z.number(),
  openInterestBase: nonnegative, openInterestUsd: nonnegative,
});
const book = z.object({
  slot: z.int().positive(), fetchedAtMs: z.int().positive(), bids: bookLevels, asks: bookLevels,
  bestBidUsd: price.nullable(), bestAskUsd: price.nullable(), midUsd: price.nullable(),
  spreadUsd: nonnegative.nullable(), spreadBps: nonnegative.nullable(),
  sell20SolEstimate: z.object({
    sizeSol: z.literal(20), grossProceedsUsd: price, averagePriceUsd: price, worstPriceUsd: price,
    slippageFromBestBidBps: nonnegative, slippageFromMidBps: nonnegative.nullable(),
  }).nullish(),
});
export const arcMarket = z.object({
  ...ArcMarketInput.shape,
  // Keep compact market metrics before candles for text-limited tool receipts.
  stats: stats.nullish(), book: book.nullish(),
  ...phoenixOrders,
  candles: z
    .array(
      z
        .object({
          time: z.number().int().positive(),
          open: price,
          high: price,
          low: price,
          close: price,
          volume: z.number().nonnegative().nullable(),
        })
        .refine(
          (c) =>
            c.high >= Math.max(c.open, c.close) &&
            c.low <= Math.min(c.open, c.close),
        ),
    )
    .min(1)
    .max(100),
  positions: z
    .array(
      z.object({
        side: z.enum(["long", "short"]),
        size: decimal,
        ...phoenixMetrics,
        entry: price,
      }),
    )
    .max(100)
    .nullable(),
}).refine(({ venue, positions, candles, openOrders, openOrdersTruncated, symbol, stats, book }) =>
  (venue === "phoenix" ? !openOrders?.some(o => o.symbol !== symbol) &&
    (symbol === "SOL" || book?.sell20SolEstimate === undefined) :
    stats === undefined && book === undefined && positions?.length === 0 && openOrders === undefined && openOrdersTruncated === undefined) &&
  candles.every((c, i) => !i || c.time > candles[i - 1]!.time) &&
  (candles.at(-1)?.time ?? Infinity) <= Date.now() / 1000 + 30,
);

const requestId = z.uuid().toLowerCase();
const address = z
  .string()
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  .refine((value) => {
    // A Solana address decodes to exactly 32 bytes, including leading zeroes.
    if (value.length > 44) return false;
    let n = 0n;
    for (const digit of value)
      n =
        n * 58n +
        BigInt(
          "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(
            digit,
          ),
        );
    const zeros = value.match(/^1*/)?.[0].length ?? 0;
    return zeros + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
  }, "Invalid Solana address");
// Keep draft amounts in decimal text so parsing never rounds a token quantity.
const amount = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,19})(?:\.\d{1,18})?$/)
  .regex(/[1-9]/);

export const ArcProposalInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("transfer"),
    requestId,
    recipient: address,
    mint: address,
    amount,
  }),
  z
    .strictObject({
      kind: z.literal("swap"),
      requestId,
      inputMint: address,
      outputMint: address,
      amount,
      slippageBps: z.int().min(1).max(5000).optional(),
    })
    .refine(
      (draft) => draft.inputMint !== draft.outputMint,
      "Swap mints must differ",
    ),
  z.strictObject({
    kind: z.literal("perp"),
    requestId,
    market: identifier,
    side: z.enum(["long", "short"]),
    sizeUsd: amount,
  }),
  z.strictObject({
    kind: z.literal("prediction"),
    requestId,
    marketId: identifier,
    outcome: z.enum(["yes", "no"]),
    amountUsd: amount,
  }),
]);

export type ArcProposalInput = z.infer<typeof ArcProposalInput>;
export const ArcProposalToolInput = z.strictObject({ draft: ArcProposalInput });
const proposal = z.object({
  id: z.uuid(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export const arcDraftReceipt = proposal.extend({
  status: z.literal("draft"),
  executionEnabled: z.literal(false),
});
const pendingDraft = proposal.extend({ draft: ArcProposalInput });
export const arcPending = z.object({
  proposals: z.array(pendingDraft),
  reviewed: z
    .array(
      z.union([
        pendingDraft.extend({ decision: z.enum(["receipt", "reject"]) }),
        pendingDraft.extend({
          decision: z.enum(["submitted", "confirmed", "failed"]),
          txSignature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/),
        }),
      ]),
    )
    .default([]),
});
export type ArcReviewedProposal = z.infer<
  typeof arcPending
>["reviewed"][number];
export type ArcPendingProposal = z.infer<
  typeof arcPending
>["proposals"][number];

// Never forward upstream bodies, exception text or validation inputs to a tool.
export class ArcRequestError extends Error {
  readonly reason: "access" | "auth" | "forbidden" | "rate" | "timeout" | "network" | "service" | "invalid" | "rejected";
  constructor(reason: ArcRequestError["reason"]) {
    super("Arc finance unavailable");
    this.reason = reason;
  }
}
