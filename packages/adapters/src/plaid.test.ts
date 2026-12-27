import type { PrismaClient } from "@saygoru/db";
import { afterEach, expect, it, vi } from "vitest";
import { plaidFinance } from "./plaid.js";
import { EncryptedSecretStore } from "./secrets.js";

afterEach(() => vi.unstubAllGlobals());
it("keeps bank credentials private, enforces per-agent access and aggregates only posted spending", async () => {
  let row: { recordId: string; ciphertext: string } | null = null;
  let registered = false;
  const tx = {
    connection: {
      findUnique: async () => (registered ? { id: "fixture" } : null),
      upsert: async () => {
        registered = true;
      },
      deleteMany: async () => {
        registered = false;
      },
    },
    bot: { findFirst: async () => ({ id: "agent" }) },
    plaidConnection: {
      findUnique: async () => row,
      upsert: async ({ create }: { create: NonNullable<typeof row> }) => {
        row = create;
      },
      delete: async () => {
        row = null;
      },
    },
    $executeRaw: async () => 0,
  };
  const prisma = {
    ...tx,
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
    bot: {
      findMany: async () => [{ id: "agent", name: "Budget" }],
      findFirst: async () => ({ id: "agent" }),
    },
  } as unknown as PrismaClient;
  const owner = { spaceId: "space", userId: "user" };
  const finance = plaidFinance(
    { prisma, secretStore: new EncryptedSecretStore("fixture encryption key") },
    owner,
  );
  const requests: string[] = [];
  const txn = {
    date: "2026-01-01",
    name: "Private grocery",
    amount: 10,
    pending: false,
    account_id: "account",
    iso_currency_code: "CAD",
    unofficial_currency_code: null,
    personal_finance_category: { primary: "FOOD_AND_DRINK" },
  };
  const pages: Record<string, unknown> = {
    "link/token/create": {
      hosted_link_url: "https://secure.plaid.com/hl/fixture",
      expiration: "2099-01-01",
      link_token: "private-link-token",
    },
    "link/token/get": {
      link_sessions: [
        {
          results: {
            item_add_results: [
              { institution: { name: "Fixture bank" }, public_token: "private-public-token" },
            ],
          },
        },
      ],
    },
    "item/public_token/exchange": { access_token: "private-access-token", item_id: "bank" },
    "transactions/get": {
      total_transactions: 5,
      transactions: [
        txn,
        { ...txn, amount: 8, iso_currency_code: "USD" },
        { ...txn, pending: true },
        { ...txn, amount: -3 },
        { ...txn, personal_finance_category: { primary: "TRANSFER_OUT" } },
      ],
    },
    "liabilities/get": {
      accounts: [
        {
          account_id: "card",
          name: "Test card",
          mask: "1234",
          type: "credit",
          balances: { current: 234, iso_currency_code: "CAD", unofficial_currency_code: null },
        },
      ],
      liabilities: {
        credit: [
          {
            account_id: "card",
            minimum_payment_amount: 25,
            next_payment_due_date: "2026-12-18",
            last_payment_date: null,
          },
        ],
      },
    },
    "item/remove": {},
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname.slice(1);
      expect(new URL(url).origin).toBe("https://sandbox.plaid.com");
      requests.push(path);
      if (!(path in pages)) throw Error("Unexpected endpoint");
      return Response.json(pages[path]);
    }),
  );
  await finance.configure({
    environment: "sandbox",
    clientId: "fixture",
    secret: "private-api-secret",
  });
  await finance.start();
  await finance.finish();
  expect(registered).toBe(true);
  await finance.finish();
  expect(requests.filter((p) => p === "item/public_token/exchange")).toHaveLength(1);
  expect(JSON.stringify(await finance.status())).not.toContain("private-");
  expect(JSON.stringify(row)).not.toContain("private-");
  await expect(finance.forAgent("agent", { view: "accounts" })).rejects.toThrow(/grant/);
  await finance.authorize("agent", "summary");
  await expect(finance.forAgent("agent", { view: "transactions" })).rejects.toThrow(/summary/);
  const report = await finance.forAgent("agent", { view: "spending_report" });
  expect(report).toMatchObject({
    excluded: 3,
    spending: [
      { currency: "CAD", total: 10 },
      { currency: "USD", total: 8 },
    ],
  });
  expect(JSON.stringify(report)).not.toContain("Private grocery");
  await finance.authorize("agent", "details");
  await expect(finance.forAgent("agent", { view: "spending_report" }, "stranger")).rejects.toThrow(
    /requesting agent/,
  );
  await expect(
    finance.forAgent("agent", { view: "transactions", institution: "bank" }),
  ).resolves.toMatchObject({
    nextOffset: null,
    transactions: expect.arrayContaining([expect.objectContaining({ name: "Private grocery" })]),
  });
  await expect(finance.forAgent("agent", { view: "credit_bills" })).resolves.toMatchObject({
    results: [
      {
        institution: "Fixture bank",
        cards: [
          {
            name: "Test card",
            currency: "CAD",
            minimum_payment_amount: 25,
            next_payment_due_date: "2026-12-18",
            last_payment_date: null,
          },
        ],
      },
    ],
  });
  await finance.authorize("agent", "none");
  await expect(finance.forAgent("agent", { view: "spending_report" })).rejects.toThrow(/grant/);
  await finance.unlink("bank");
  expect(registered).toBe(false);
  await finance.forget();
  expect(row).toBeNull();
});
