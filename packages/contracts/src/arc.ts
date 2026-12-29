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
  section: financeSection.optional(),
  limit: z.number().int().min(1).max(50).optional(),
  offset: z.number().int().min(0).max(999999).optional(),
  before: signature.optional(),
}).refine(({ section, limit, offset, before }) =>
  !section ? limit === undefined && offset === undefined && before === undefined
    : section === "transactions" ? offset === undefined : before === undefined,
);
export type ArcFinanceInput = z.infer<typeof ArcFinanceInput>;

const lendAsset = z.object({
  mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  symbol: label.catch("UNKNOWN"),
  amount: decimal,
  usd: z.number().nonnegative().nullable(),
});

export const arcSnapshot = z.object({
  next: z.partialRecord(financeSection, ArcFinanceInput).optional(),
  asOf: z.string().datetime(),
  truncated: z.array(financeSection).max(3),
  holdings: z
    .array(
      z.object({
        mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
        isNative: z.boolean().optional(),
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
      }),
    )
    .max(50)
    .nullable(),
  unavailablePositions: z.array(z.enum(["phoenix", "prediction", "earn", "borrow"])).max(4).optional(),
  positions: z
    .array(z.union([
      z.object({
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
        valueUsd: z.number().nonnegative().nullable(),
      }),
      z.object({
        kind: z.literal("earn"),
        receiptMint: lendAsset.shape.mint,
        shares: decimal,
        underlying: lendAsset,
      }),
      z.object({
        kind: z.literal("borrow"),
        vaultId: z.number().int().nonnegative(),
        liquidated: z.boolean(),
        collateral: lendAsset,
        debt: lendAsset,
      }),
    ]))
    .max(100)
    .nullable(),
});

export const arcDiscovery = z.object({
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
        yesPrice: z.number().min(0).max(1).nullable(),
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
export const arcMarket = z.object({
  ...ArcMarketInput.shape,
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
        entry: price,
      }),
    )
    .max(100),
});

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
