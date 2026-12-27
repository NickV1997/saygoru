import { createHash, randomUUID } from "node:crypto";
import type { SecretStore } from "@saygoru/adapter-kit";
import type { FinanceStatus } from "@saygoru/contracts";
import type { Prisma, PrismaClient } from "@saygoru/db";
import * as z from "zod";

export class FinanceError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
// Errors the owner fixes by signing in again through Plaid Link update mode.
const reauthCodes = new Set(["ITEM_LOGIN_REQUIRED", "PENDING_EXPIRATION", "PENDING_DISCONNECT"]);
const needsLogin = (error: unknown) =>
  error instanceof FinanceError && reauthCodes.has(error.code ?? "");
const loginMessage = (name: string) =>
  `${name} needs you to sign in again. Open Integrations → Plaid and choose Reconnect.`;
const EXPIRY_WARNING_MS = 7 * 86400000;
type Owner = { spaceId: string; userId: string };
type Env = NonNullable<FinanceStatus["environment"]>;
type Role = FinanceStatus["agents"][number]["role"];
type Credentials = { environment: Env; clientId: string; secret: string };
type Login = "required" | "expiring";
type Item = { id: string; name: string; token: string; login?: Login };
type Vault = Credentials & {
  items: Item[];
  grants: Record<string, Role>;
  pending?: { token: string; url: string; expires: string; itemId?: string };
};
type Deps = { prisma: PrismaClient; secretStore: SecretStore };
const required = (state: Vault | null) => {
  if (!state) throw new FinanceError("Save your Plaid credentials first.");
  return state;
};

async function post<T>(config: Credentials, path: string, body: object, schema: z.ZodType<T>) {
  let response: Response;
  try {
    response = await fetch(`https://${config.environment}.plaid.com/${path}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      headers: {
        "Content-Type": "application/json",
        "PLAID-CLIENT-ID": config.clientId,
        "PLAID-SECRET": config.secret,
        "Plaid-Version": "2020-09-14",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new FinanceError("Could not reach Plaid. Try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = z
      .string()
      .regex(/^[A-Z_]{2,64}$/)
      .safeParse(data?.error_code);
    if (code.success && reauthCodes.has(code.data))
      throw new FinanceError("This institution needs you to sign in again.", code.data);
    throw new FinanceError(
      `Plaid returned ${code.success ? code.data : response.status}.`,
      code.success ? code.data : undefined,
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new FinanceError("Plaid returned an incomplete response.");
  return parsed.data;
}

const accountSchema = z.object({
  account_id: z.string(),
  name: z.string(),
  mask: z.string().nullable(),
  type: z.string(),
  balances: z.object({
    current: z.number().nullable(),
    iso_currency_code: z.string().nullable(),
    unofficial_currency_code: z.string().nullable(),
  }),
});
async function accounts(state: Vault, item: Item) {
  const result = await post(
    state,
    "accounts/get",
    { access_token: item.token },
    z.object({ accounts: z.array(accountSchema) }),
  );
  return result.accounts.map((a) => ({
    accountId: a.account_id,
    name: a.name,
    mask: a.mask,
    type: a.type,
    balance: a.balances.current,
    currency: a.balances.iso_currency_code ?? a.balances.unofficial_currency_code,
  }));
}
const itemFor = (state: Vault, id: string) => {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new FinanceError("This institution is no longer linked.");
  return item;
};

// Asks Plaid whether an item can still sync or is about to lose consent.
async function health(state: Vault, item: Item): Promise<Login | undefined> {
  const { item: info } = await post(
    state,
    "item/get",
    { access_token: item.token },
    z.object({
      item: z.object({
        error: z.object({ error_code: z.string() }).nullish(),
        consent_expiration_time: z.string().nullish(),
      }),
    }),
  );
  if (info.error && reauthCodes.has(info.error.error_code)) return "required";
  const expires = info.consent_expiration_time ? Date.parse(info.consent_expiration_time) : NaN;
  if (expires - Date.now() < EXPIRY_WARNING_MS) return "expiring";
  return undefined;
}

export function plaidFinance(deps: Deps, actor: Owner) {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const where = { spaceId_userId: owner };
  const connectionId = `plaid-${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}`;
  async function syncConnection(tx: Prisma.TransactionClient, state: Vault | null) {
    if (!state?.items.length) {
      await tx.connection.deleteMany({
        where: { ...owner, id: connectionId, connectorId: "plaid" },
      });
      return;
    }
    await tx.connection.upsert({
      where: { id: connectionId },
      update: { status: "connected" },
      create: {
        ...owner,
        id: connectionId,
        connectorId: "plaid",
        provider: "plaid",
        displayName: "Plaid",
        status: "connected",
      },
    });
  }
  async function open(row: { ciphertext: string; recordId: string } | null): Promise<Vault | null> {
    return row
      ? JSON.parse(await deps.secretStore.load(row.ciphertext, { recordId: row.recordId }))
      : null;
  }
  const read = async () => open(await deps.prisma.plaidConnection.findUnique({ where }));
  // Records that these items need the owner to sign in again; never throws over a stale id.
  async function markLogin(ids: string[]) {
    if (!ids.length) return;
    await change(async (state) => {
      for (const item of state?.items ?? []) if (ids.includes(item.id)) item.login = "required";
      return { state, value: true };
    });
  }
  async function change<T>(
    fn: (
      value: Vault | null,
      tx: Prisma.TransactionClient,
    ) => Promise<{ state: Vault | null; value: T }>,
  ) {
    const result = await deps.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(owner)}, 0))`;
        const old = await tx.plaidConnection.findUnique({ where });
        const previous = await open(old);
        const before = JSON.stringify(previous);
        const { state, value } = await fn(previous, tx);
        await syncConnection(tx, state);
        if (JSON.stringify(state) === before) return { value, old: null };
        if (state) {
          const recordId = randomUUID();
          const { ciphertext } = await deps.secretStore.put(
            JSON.stringify(state),
            {
              ...owner,
              operationId: recordId,
              traceId: recordId,
              signal: AbortSignal.timeout(10000),
            },
            { recordId },
          );
          await tx.plaidConnection.upsert({
            where,
            create: { ...owner, recordId, ciphertext },
            update: { recordId, ciphertext },
          });
        } else if (old) await tx.plaidConnection.delete({ where });
        return { value, old };
      },
      { timeout: 50000, maxWait: 10000 },
    );
    if (result.old)
      await deps.secretStore
        .delete(result.old.ciphertext, { recordId: result.old.recordId })
        .catch(() => {});
    return result.value;
  }
  return {
    async connected() {
      if (
        await deps.prisma.connection.findUnique({
          where: { id: connectionId },
          select: { id: true },
        })
      )
        return true;
      // Older installs stored their linked items only in the vault. Register them under the same lock as unlink.
      if (!(await read())?.items.length) return false;
      return change(async (state) => ({ state, value: Boolean(state?.items.length) }));
    },
    async agentRole(botId: string): Promise<Role> {
      const state = await read();
      return state?.items.length ? (state.grants[botId] ?? "none") : "none";
    },
    async status(): Promise<FinanceStatus> {
      const [state, bots] = await Promise.all([
        read(),
        deps.prisma.bot.findMany({
          where: { ...owner, archivedAt: null, wizard: false },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
      ]);
      return {
        environment: state?.environment ?? null,
        pending: Boolean(state?.pending),
        reconnecting: state?.pending?.itemId ?? null,
        institutions:
          state?.items.map(({ id, name, login }) => ({ id, name, login: login ?? null })) ?? [],
        agents: bots.map((b) => ({ ...b, role: state?.grants[b.id] ?? "none" })),
      };
    },
    configure(config: Credentials) {
      return change(async (state) => {
        if (
          state?.items.length &&
          (state.environment !== config.environment || state.clientId !== config.clientId)
        )
          throw new FinanceError(
            "Disconnect the institutions before changing Plaid clients or environments.",
          );
        if (state?.items.length && state.secret !== config.secret)
          await accounts({ ...state, ...config }, state.items[0]!);
        return {
          state: {
            ...config,
            items: state?.items ?? [],
            grants:
              state?.environment === config.environment && state.clientId === config.clientId
                ? state.grants
                : {},
          },
          value: true,
        };
      });
    },
    start() {
      return change(async (value) => {
        const state = required(value);
        if (
          !state.pending ||
          state.pending.itemId ||
          Date.parse(state.pending.expires) <= Date.now()
        ) {
          const link = await post(
            state,
            "link/token/create",
            {
              client_name: "Saygoru Agent",
              language: "en",
              country_codes: ["US", "CA"],
              user: { client_user_id: owner.userId },
              products: ["transactions"],
              optional_products: ["liabilities"],
              hosted_link: {},
            },
            z.object({
              link_token: z.string(),
              expiration: z.string(),
              hosted_link_url: z.string().url(),
            }),
          );
          const url = new URL(link.hosted_link_url);
          if (url.origin !== "https://secure.plaid.com" || url.username || url.password)
            throw new FinanceError("Plaid returned an unexpected link.");
          state.pending = { token: link.link_token, url: url.href, expires: link.expiration };
        }
        return { state, value: { url: state.pending.url } };
      });
    },
    finish() {
      return change(async (value) => {
        const state = required(value);
        if (!state.pending) return { state, value: state.items.length > 0 };
        const { itemId } = state.pending;
        if (itemId) {
          const item = state.items.find((i) => i.id === itemId);
          if (!item) {
            delete state.pending;
            return { state, value: false };
          }
          // Update mode keeps the same access token; Plaid clears the item error once
          // the owner signs in, so item health is the source of truth.
          const login = await health(state, item);
          if (login === "required") return { state, value: false };
          if (login) item.login = login;
          else delete item.login;
          delete state.pending;
          return { state, value: true };
        }
        const added = z.object({
          public_token: z.string(),
          institution: z.object({ name: z.string() }).nullish(),
        });
        const result = await post(
          state,
          "link/token/get",
          { link_token: state.pending.token },
          z.object({
            link_sessions: z
              .array(
                z.object({
                  on_success: z
                    .object({
                      public_token: z.string(),
                      metadata: z
                        .object({ institution: z.object({ name: z.string() }).nullish() })
                        .nullish(),
                    })
                    .nullish(),
                  results: z.object({ item_add_results: z.array(added).nullish() }).nullish(),
                }),
              )
              .nullish(),
          }),
        );
        const completed = result.link_sessions?.flatMap((s) =>
          s.results?.item_add_results?.length
            ? s.results.item_add_results
            : s.on_success
              ? [
                  {
                    public_token: s.on_success.public_token,
                    institution: s.on_success.metadata?.institution,
                  },
                ]
              : [],
        )[0];
        if (!completed) return { state, value: false };
        const item = await post(
          state,
          "item/public_token/exchange",
          { public_token: completed.public_token },
          z.object({ item_id: z.string(), access_token: z.string() }),
        );
        state.items.push({
          id: item.item_id,
          token: item.access_token,
          name: completed.institution?.name ?? "Linked institution",
        });
        delete state.pending;
        return { state, value: true };
      });
    },
    reconnect(id: string) {
      return change(async (value) => {
        const state = required(value);
        const item = itemFor(state, id);
        if (
          state.pending &&
          state.pending.itemId === id &&
          Date.parse(state.pending.expires) > Date.now()
        )
          return { state, value: { url: state.pending.url } };
        if (
          state.pending &&
          !state.pending.itemId &&
          Date.parse(state.pending.expires) > Date.now()
        )
          throw new FinanceError("Finish linking the new institution before reconnecting another.");
        // Update mode: pass the existing access token and no products.
        const link = await post(
          state,
          "link/token/create",
          {
            client_name: "Saygoru Agent",
            language: "en",
            country_codes: ["US", "CA"],
            user: { client_user_id: owner.userId },
            access_token: item.token,
            hosted_link: {},
          },
          z.object({
            link_token: z.string(),
            expiration: z.string(),
            hosted_link_url: z.string().url(),
          }),
        );
        const url = new URL(link.hosted_link_url);
        if (url.origin !== "https://secure.plaid.com" || url.username || url.password)
          throw new FinanceError("Plaid returned an unexpected link.");
        state.pending = {
          token: link.link_token,
          url: url.href,
          expires: link.expiration,
          itemId: id,
        };
        return { state, value: { url: url.href } };
      });
    },
    // Refreshes each institution's sign-in state from Plaid. Unreachable items keep their last state.
    async check() {
      const state = await read();
      if (!state?.items.length) return this.status();
      const found = new Map<string, Login | undefined>();
      await Promise.all(
        state.items.map(async (item) => {
          try {
            found.set(item.id, await health(state, item));
          } catch (error) {
            if (needsLogin(error)) found.set(item.id, "required");
          }
        }),
      );
      await change(async (current) => {
        for (const item of current?.items ?? []) {
          if (!found.has(item.id)) continue;
          const login = found.get(item.id);
          if (login) item.login = login;
          else delete item.login;
        }
        return { state: current, value: true };
      });
      return this.status();
    },
    unlink(id: string) {
      return change(async (value) => {
        const state = required(value);
        const item = itemFor(state, id);
        try {
          await post(state, "item/remove", { access_token: item.token }, z.object({}));
        } catch (error) {
          if (!(error instanceof FinanceError && error.code === "INVALID_ACCESS_TOKEN"))
            throw error;
        }
        state.items = state.items.filter((i) => i.id !== id);
        return { state, value: true };
      });
    },
    forget() {
      return change(async (state) => {
        if (state?.items.length) throw new FinanceError("Disconnect each institution first.");
        return { state: null, value: true };
      });
    },
    authorize(botId: string, role: Role) {
      return change(async (value, tx) => {
        const state = required(value);
        if (
          !(await tx.bot.findFirst({
            where: { ...owner, id: botId, archivedAt: null, wizard: false },
            select: { id: true },
          }))
        )
          throw new FinanceError("Choose an active agent in this space.");
        if (role === "none") delete state.grants[botId];
        else state.grants[botId] = role;
        return { state, value: true };
      });
    },
    async accounts(id: string) {
      const state = required(await read());
      const item = itemFor(state, id);
      try {
        return await accounts(state, item);
      } catch (error) {
        if (!needsLogin(error)) throw error;
        await markLogin([item.id]);
        throw new FinanceError(loginMessage(item.name), (error as FinanceError).code);
      }
    },
    async forAgent(botId: string, inputs: unknown, requestingBotId?: string) {
      const state = await read();
      const role = state?.grants[botId];
      if (!state || !role || role === "none")
        throw new FinanceError("The owner must grant this agent access in Integrations → Plaid.");
      const args = financeQuery.safeParse(inputs);
      if (!args.success)
        throw new FinanceError("Use a supported view, valid dates and a nonnegative offset.");
      if (
        requestingBotId &&
        (!["details", "summary"].includes(state.grants[requestingBotId] ?? "none") ||
          args.data.view !== "spending_report")
      )
        throw new FinanceError(
          "Agent-to-agent requests require summary access for the requesting agent and can only retrieve a spending report.",
        );
      const expired: string[] = [];
      const result = await agentRead(state, role, args.data, expired);
      await markLogin(expired);
      return result;
    },
  };
}

const financeQuery = z.object({
  view: z.enum(["institutions", "accounts", "transactions", "credit_bills", "spending_report"]),
  institution: z.string().optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  offset: z.number().int().nonnegative().default(0),
});
const txnSchema = z.object({
  date: z.string(),
  name: z.string(),
  amount: z.number(),
  pending: z.boolean(),
  account_id: z.string(),
  iso_currency_code: z.string().nullable(),
  unofficial_currency_code: z.string().nullable(),
  personal_finance_category: z.object({ primary: z.string() }).nullish(),
});
type Txn = z.infer<typeof txnSchema>;
function currency(t: Txn) {
  return t.iso_currency_code ?? t.unofficial_currency_code;
}
export function summarizeSpending(rows: Txn[]) {
  const totals = new Map<string, Map<string, number>>();
  let excluded = 0;
  for (const t of rows) {
    const category = t.personal_finance_category?.primary ?? "UNCATEGORIZED";
    const unit = currency(t);
    if (
      t.pending ||
      !unit ||
      t.amount <= 0 ||
      ["TRANSFER_IN", "TRANSFER_OUT", "LOAN_PAYMENTS"].includes(category)
    ) {
      excluded++;
      continue;
    }
    const groups = totals.get(unit) ?? new Map<string, number>();
    groups.set(category, (groups.get(category) ?? 0) + t.amount);
    totals.set(unit, groups);
  }
  return {
    spending: [...totals].flatMap(([currency, groups]) =>
      [...groups].map(([category, total]) => ({
        currency,
        category,
        total: Number(total.toFixed(2)),
      })),
    ),
    excluded,
  };
}
async function agentRead(
  state: Vault,
  role: Role,
  args: z.infer<typeof financeQuery>,
  expired: string[],
) {
  if (role === "summary" && args.view !== "spending_report")
    throw new FinanceError("This agent has spending-summary access only.");
  if (args.view === "institutions") return state.items.map(({ id, name }) => ({ id, name }));
  const day = 86400000;
  const today = new Date().toISOString().slice(0, 10);
  const end = args.end ?? today;
  const start = args.start ?? new Date(Date.parse(end) - 29 * day).toISOString().slice(0, 10);
  if (start > end || end > today || Date.parse(end) - Date.parse(start) > 365 * day)
    throw new FinanceError("Choose a period of up to one year ending today or earlier.");
  const items = args.institution ? [itemFor(state, args.institution)] : state.items;
  if (args.view === "transactions" && !args.institution)
    throw new FinanceError("Choose an institution from the institutions view.");
  const report: Txn[] = [];
  const results: unknown[] = [];
  const coverage: { institution: string; error: string }[] = [];
  for (const item of items) {
    try {
      if (args.view === "accounts") {
        results.push({ institution: item.name, accounts: await accounts(state, item) });
        continue;
      }
      if (args.view === "credit_bills") {
        const credit = z.object({
          account_id: z.string(),
          next_payment_due_date: z.string().nullish(),
          minimum_payment_amount: z.number().nullish(),
          last_payment_date: z.string().nullish(),
          last_payment_amount: z.number().nullish(),
          last_statement_balance: z.number().nullish(),
          is_overdue: z.boolean().nullish(),
        });
        const data = await post(
          state,
          "liabilities/get",
          { access_token: item.token },
          z.object({
            accounts: z.array(accountSchema),
            liabilities: z.object({ credit: z.array(credit).nullish() }),
          }),
        );
        results.push({
          institution: item.name,
          cards: (data.liabilities.credit ?? []).map((c) => {
            const a = data.accounts.find((a) => a.account_id === c.account_id);
            return {
              ...c,
              name: a?.name,
              currency: a?.balances.iso_currency_code ?? a?.balances.unofficial_currency_code,
            };
          }),
        });
        continue;
      }
      let offset = args.view === "transactions" ? args.offset : 0;
      const count = args.view === "transactions" ? 100 : 500;
      const seen: Txn[] = [];
      while (true) {
        const data = await post(
          state,
          "transactions/get",
          {
            access_token: item.token,
            start_date: start,
            end_date: end,
            options: { offset, count },
          },
          z.object({
            transactions: z.array(txnSchema),
            total_transactions: z.number().int().nonnegative(),
          }),
        );
        offset += data.transactions.length;
        if (args.view === "transactions")
          return {
            start,
            end,
            transactions: data.transactions.map((t) => ({
              date: t.date,
              name: t.name,
              accountId: t.account_id,
              amount: t.amount,
              currency: currency(t),
              pending: t.pending,
              category: t.personal_finance_category?.primary,
            })),
            nextOffset: offset < data.total_transactions ? offset : null,
          };
        seen.push(...data.transactions);
        if (offset >= data.total_transactions) break;
        if (!data.transactions.length || offset >= 10000)
          throw new FinanceError("Too many transactions for this report. Choose a shorter period.");
      }
      report.push(...seen);
    } catch (error) {
      if (!(error instanceof FinanceError)) throw error;
      if (needsLogin(error)) expired.push(item.id);
      coverage.push({
        institution: item.name,
        error: needsLogin(error) ? loginMessage(item.name) : error.message,
      });
    }
  }
  if (args.view === "spending_report")
    return {
      start,
      end,
      ...summarizeSpending(report),
      linkedInstitutions: items.length,
      unavailable: coverage,
      method:
        "Positive posted amounts by currency and category. Excludes credits, pending transactions, transfers and loan payments. Uncategorized outflows can include transfers. Refunds are not netted.",
    };
  return { results, unavailable: coverage };
}
