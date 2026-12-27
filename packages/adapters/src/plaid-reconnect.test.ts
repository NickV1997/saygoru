import type { SecretStore } from "@saygoru/adapter-kit";
import type { PrismaClient } from "@saygoru/db";
import { afterEach, expect, it, vi } from "vitest";
import { plaidFinance } from "./plaid.js";

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  let vault = JSON.stringify({
    environment: "production",
    clientId: "test",
    secret: "test",
    items: [{ id: "item", name: "Simplii", token: "access-simplii" }],
    grants: { coach: "details" },
  });
  const tx = {
    $executeRaw: vi.fn(),
    plaidConnection: {
      findUnique: async () => ({ ciphertext: vault, recordId: "test" }),
      upsert: async ({ update }: { update: { ciphertext: string } }) => {
        vault = update.ciphertext;
      },
    },
    connection: {
      findUnique: async () => null,
      upsert: async () => {},
      deleteMany: async () => {},
    },
    bot: { findMany: async () => [] },
  };
  const prisma = {
    ...tx,
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaClient;
  const secretStore = {
    load: async (value: string) => value,
    put: async (value: string) => ({ ciphertext: value }),
    delete: async () => {},
  } as unknown as SecretStore;
  return {
    api: plaidFinance({ prisma, secretStore }, { spaceId: "s", userId: "u" }),
    vault: () => JSON.parse(vault),
  };
}

function plaid(state: { loginRequired: boolean; consent?: string | null }) {
  const bodies: Record<string, Record<string, unknown>> = {};
  const loginError = () => Response.json({ error_code: "ITEM_LOGIN_REQUIRED" }, { status: 400 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      bodies[path] = JSON.parse(String(init.body));
      if (path === "/item/get")
        return Response.json({
          item: {
            error: state.loginRequired ? { error_code: "ITEM_LOGIN_REQUIRED" } : null,
            consent_expiration_time: state.consent ?? null,
          },
        });
      if (path === "/link/token/create")
        return Response.json({
          link_token: "link-update",
          expiration: new Date(Date.now() + 3600000).toISOString(),
          hosted_link_url: "https://secure.plaid.com/hl/update",
        });
      if (path === "/accounts/get" || path === "/transactions/get")
        return state.loginRequired
          ? loginError()
          : Response.json({ accounts: [], transactions: [], total_transactions: 0 });
      return Response.json({});
    }),
  );
  return bodies;
}

it("flags a bank that needs sign-in and repairs it with Link update mode", async () => {
  const { api, vault } = fixture();
  const bank = { loginRequired: true };
  const bodies = plaid(bank);

  const checked = await api.check();
  expect(checked.institutions).toEqual([{ id: "item", name: "Simplii", login: "required" }]);

  const { url } = await api.reconnect("item");
  expect(url).toBe("https://secure.plaid.com/hl/update");
  // Update mode: existing access token, no products.
  expect(bodies["/link/token/create"]).toMatchObject({ access_token: "access-simplii" });
  expect(bodies["/link/token/create"]).not.toHaveProperty("products");
  expect((await api.status()).reconnecting).toBe("item");

  // Owner has not signed in yet.
  expect(await api.finish()).toBe(false);
  expect(vault().pending.itemId).toBe("item");

  bank.loginRequired = false;
  expect(await api.finish()).toBe(true);
  const after = await api.status();
  expect(after.reconnecting).toBeNull();
  expect(after.pending).toBe(false);
  expect(after.institutions[0]).toMatchObject({ login: null });
  // Same item and token survive: no new item is exchanged or added.
  expect(vault().items).toEqual([{ id: "item", name: "Simplii", token: "access-simplii" }]);
});

it("marks the bank when an account or agent read hits ITEM_LOGIN_REQUIRED", async () => {
  const { api } = fixture();
  plaid({ loginRequired: true });
  await expect(api.accounts("item")).rejects.toThrow(/Simplii needs you to sign in again/);
  expect((await api.status()).institutions[0]?.login).toBe("required");

  const second = fixture();
  plaid({ loginRequired: true });
  const result = await second.api.forAgent("coach", { view: "accounts" });
  expect(result).toMatchObject({
    unavailable: [{ institution: "Simplii", error: expect.stringMatching(/Reconnect/) }],
  });
  expect((await second.api.status()).institutions[0]?.login).toBe("required");
});

it("warns before consent expires and does not hijack an in-progress new link", async () => {
  const { api, vault } = fixture();
  plaid({ loginRequired: false, consent: new Date(Date.now() + 2 * 86400000).toISOString() });
  expect((await api.check()).institutions[0]?.login).toBe("expiring");

  await api.start();
  expect(vault().pending.itemId).toBeUndefined();
  await expect(api.reconnect("item")).rejects.toThrow(/Finish linking the new institution/);
});
