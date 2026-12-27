import type { SecretStore } from "@saygoru/adapter-kit";
import type { PrismaClient } from "@saygoru/db";
import { afterEach, expect, it, vi } from "vitest";
import { plaidFinance } from "./plaid.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["results", "on_success"])(
  "registers a completed %s link and reads accounts only for authorized agents",
  async (shape) => {
    let vault = JSON.stringify({
      environment: "sandbox",
      clientId: "test",
      secret: "test",
      pending: { token: "pending" },
      items: [],
      grants: { coach: "details", assistant: "summary" },
    });
    let connected = false;
    const tx = {
      $executeRaw: vi.fn(),
      plaidConnection: {
        findUnique: async () => ({ ciphertext: vault, recordId: "test" }),
        upsert: async ({ update }: { update: { ciphertext: string } }) => {
          vault = update.ciphertext;
        },
      },
      connection: {
        findUnique: async () => (connected ? { id: "test" } : null),
        upsert: async () => {
          connected = true;
        },
        deleteMany: async () => {
          connected = false;
        },
      },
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
    const api = plaidFinance({ prisma, secretStore }, { spaceId: "s", userId: "u" });
    const item = { public_token: "fixture-public", institution: { name: "Fixture bank" } };
    const session =
      shape === "results"
        ? { results: { item_add_results: [item] } }
        : {
            on_success: {
              public_token: item.public_token,
              metadata: { institution: item.institution },
            },
          };
    const replies: Record<string, unknown> = {
      "/link/token/get": { link_sessions: [session] },
      "/item/public_token/exchange": { item_id: "item", access_token: "fixture-access" },
      "/accounts/get": {
        accounts: [
          {
            account_id: "a",
            name: "Chequing",
            mask: null,
            type: "depository",
            balances: { current: 42, iso_currency_code: "CAD", unofficial_currency_code: null },
          },
        ],
      },
      "/item/remove": {},
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => Response.json(replies[new URL(url).pathname])),
    );
    expect(await api.connected()).toBe(false);
    expect(await api.finish()).toBe(true);
    expect(await api.connected()).toBe(true);
    const toolsFor = async (botId: string) =>
      selectBuiltinToolsForRun({
        ticketBoardEnabled: false,
        graphicalToolsAllowed: false,
        pageBrowserAllowed: false,
        groupId: null,
        trigger: "user",
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        plaidAccess: (await api.agentRole(botId)) !== "none",
      }).map((t) => t.name);
    expect(await toolsFor("coach")).toContain("read_finances");
    expect(await toolsFor("other")).not.toContain("read_finances");
    expect(await api.forAgent("coach", { view: "accounts" })).toMatchObject({
      results: [{ accounts: [{ balance: 42, currency: "CAD" }] }],
      unavailable: [],
    });
    await expect(api.forAgent("assistant", { view: "accounts" })).rejects.toThrow(/summary/);
    await api.unlink("item");
    expect(await api.connected()).toBe(false);
    expect(await toolsFor("coach")).not.toContain("read_finances");
  },
);
