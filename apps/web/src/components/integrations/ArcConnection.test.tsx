// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArcChatCard, ArcAgentPicker, ArcConnection, useArcStatus } from "./ArcConnection";

vi.mock("../../lib/rpc", () => ({
  withSpaceHeaders: (headers: HeadersInit) => new Headers(headers),
}));
vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray) => strings.join("");
  return {
    useLingui: () => ({ t }),
    Trans: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@saygoru/ui-web", () => ({ Button: "button" }));

const api = vi.fn();
const open = vi.fn();
const disconnected = {
  reviewOrigin: "https://arc.example",
  enabled: true,
  connected: false,
  scopes: [],
};
const host = document.createElement("div");
let root: Root;
let client: QueryClient;
function Card({ id }: { id: string }) {
  const status = useArcStatus(id);
  return status.data ? <ArcConnection key={id} agentId={id} status={status} /> : null;
}
async function show(id = "a:1") {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Card id={id} />
      </QueryClientProvider>,
    ),
  );
  await advance(10);
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function click(index?: number) {
  await act(async () => {
    (index === undefined
      ? host.querySelector("button")
      : host.querySelectorAll("input")[index]
    )?.click();
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", api);
  vi.stubGlobal("open", open);
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient();
  api.mockResolvedValueOnce(Response.json(disconnected));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

it("shows paired access without a calendar expiry", async () => {
  api.mockReset().mockResolvedValueOnce(Response.json({
    ...disconnected, connected: true, scopes: ["wallet:read"], expiresAt: null,
  }));
  await show();
  expect(host.textContent).toContain("until revoked");
  expect(host.textContent).not.toContain("Expires");
});

it("submits the masked key once, refreshes status and disconnects this bot", async () => {
  api
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(
      Response.json({ ...disconnected, connected: true, scopes: ["wallet:read"] }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(input.autocomplete).toBe("off");
  input.value = " test-credential ";
  await click();
  expect(input.value).toBe("");
  expect(api).toHaveBeenCalledWith(
    "/api/arc/a%3A1/connect",
    expect.objectContaining({
      body: JSON.stringify({ apiKey: "test-credential" }),
      method: "POST",
      cache: "no-store",
      redirect: "error",
    }),
  );
  await advance(10);
  expect(host.textContent).toContain("Read wallet");
  expect(host.querySelector("input")).toBeNull();
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain("test-credential");
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(open).not.toHaveBeenCalled();
  await click();
  expect(api).toHaveBeenCalledWith(
    "/api/arc/a%3A1/disconnect",
    expect.objectContaining({ body: "{}" }),
  );
});

it("does not echo a rejected credential or retain it for retry", async () => {
  api
    .mockResolvedValueOnce(new Response("test-credential", { status: 401 }))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  const input = host.querySelector("input")!;
  input.value = "test-credential";
  await click();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Check your Arc API key");
  expect(input.value).toBe("");
  expect(host.textContent).not.toContain("test-credential");
});

async function openMarket(response: Promise<Response>) {
  api
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        enabled: true,
        connected: true,
        scopes: ["finance:read"],
      }),
    )
    .mockReturnValueOnce(response);
  await show();
  expect(api).toHaveBeenCalledTimes(1);
  const details = host.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  return details;
}

it("inspects market candles, retains stale data after poll failure and stops on close", async () => {
  const now = Math.floor(Date.now() / 1000);
  const market = {
    venue: "spot",
    symbol: "SOL",
    interval: "1h",
    candles: [
      {
        time: now - 3600,
        open: 100,
        high: 101,
        low: 96,
        close: 97,
        volume: null,
      },
      { time: now, open: 97, high: 110, low: 96, close: 105, volume: 42 },
    ],
    positions: [],
  };
  const details = await openMarket(Promise.resolve(Response.json(market)));
  await advance(10);
  expect(api.mock.calls[1]?.[0]).toBe("/api/arc/a%3A1/market?venue=spot&symbol=SOL&interval=1h");
  expect(details.textContent).toContain("5.00%");
  expect(details.textContent).toContain("42 SOL");
  expect(details.textContent).not.toContain("Long");
  api.mockResolvedValueOnce(Response.json({
    ...market,
    venue: "phoenix",
    positions: [{ side: "long", size: "2", entry: 95 }],
  }));
  const venue = details.querySelector("select")!;
  await act(async () => {
    venue.value = "phoenix";
    venue.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await advance(10);
  expect(api.mock.calls[2]?.[0]).toBe("/api/arc/a%3A1/market?venue=phoenix&symbol=SOL&interval=1h");
  api.mockRejectedValueOnce(new Error("offline"));
  expect(details.textContent).toContain("Long 2 SOL · Entry $95.00");
  expect(details.querySelectorAll("svg rect")).toHaveLength(3);
  const slider = details.querySelector("input")!;
  await act(async () => {
    slider.stepDown();
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(details.textContent).toContain("C 97.00");
  expect(details.textContent).toContain("Volume —");
  await advance(15000);
  expect(details.textContent).toContain("stale");
  expect(details.querySelector("svg")).toBeTruthy();
  await act(async () => {
    details.open = false;
    details.dispatchEvent(new Event("toggle"));
  });
  expect(api).toHaveBeenCalledTimes(4);
  await advance(30000);
  expect(api).toHaveBeenCalledTimes(4);
});

it("cancels pending market requests and rejects data for another venue", async () => {
  const details = await openMarket(new Promise(() => {}));
  api.mockResolvedValueOnce(
    Response.json({
      venue: "spot",
      symbol: "SOL",
      interval: "1h",
      candles: [{ time: 3600, open: 97, high: 110, low: 96, close: 105, volume: 42 }],
      positions: [],
    }),
  );
  const venue = details.querySelector("select")!;
  await act(async () => {
    venue.value = "phoenix";
    venue.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await advance(10);
  expect(api.mock.calls[1]?.[1].signal.aborted).toBe(true);
  expect(api.mock.calls[2]?.[0]).toContain("venue=phoenix");
  expect(details.textContent).toContain("unavailable");
});

it("shows exact draft details with an Arc-only review link and removes it at expiry", async () => {
  const id = "f6dd1880-ce73-4820-bcab-b05504cffedf";
  const reviewUrl = `https://arc.example/agent/review?id=${id}`;
  api
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        enabled: true,
        connected: true,
        scopes: ["transfer:propose"],
        reviewOrigin: "https://arc.example",
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        reviewed: ["receipt", "reject", "confirmed"].map((decision) => ({
          id: decision,
          ...(decision === "confirmed" ? { txSignature: "A".repeat(88) } : {}),
          decision,
          expiresAt: new Date(Date.now() + 2000).toISOString(),
          draft: {
            kind: "transfer",
            amount: "1",
            recipient: "1".repeat(32),
            mint: "1".repeat(32),
          },
        })),
        proposals: [
          {
            id,
            reviewUrl,
            expiresAt: new Date(Date.now() + 2000).toISOString(),
            draft: {
              kind: "transfer",
              requestId: id,
              amount: "0.000000000000000001",
              recipient: "1".repeat(32),
              mint: "So11111111111111111111111111111111111111112",
            },
          },
        ],
      }),
    );
  await show();
  await advance(20);
  expect(api).toHaveBeenLastCalledWith(
    "/api/arc/a%3A1/proposals",
    expect.objectContaining({ method: "GET" }),
  );
  const card = host.querySelector("article");
  expect(card?.textContent).toContain("0.000000000000000001");
  expect(card?.textContent).toContain("Recipient");
  expect(card?.textContent).toContain("Expires");
  expect(card?.querySelector("a")?.href).toBe(reviewUrl);
  expect(card?.querySelector("a")?.rel).toBe("noopener noreferrer");
  expect(host.textContent).toContain("Signed in Arc · No transaction sent");
  expect(host.textContent).toContain("Rejected in Arc");
  expect(host.querySelectorAll("article a")).toHaveLength(2);
  await advance(2000);
  expect(host.querySelectorAll("article")).toHaveLength(1);
  expect(host.querySelector("article a")?.getAttribute("href")).toBe(
    `https://explorer.solana.com/tx/${"A".repeat(88)}`,
  );
});

it("loads discovery in Arc settings and keeps partial results", async () => {
  api
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({
        enabled: true,
        connected: true,
        scopes: ["finance:read"],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        tokens: null,
        predictions: [{ title: "Sample market", yesPrice: 0.42 }],
      }),
    );
  await show();
  expect(api).toHaveBeenCalledTimes(1);
  const discovery = host.querySelectorAll("details")[1]!;
  await act(async () => {
    discovery.open = true;
    discovery.dispatchEvent(new Event("toggle"));
  });
  await advance(15);
  expect(api.mock.calls[1]?.[0]).toBe("/api/arc/a%3A1/discovery");
  expect(host.textContent).toContain("Sample market");
  expect(host.textContent).toContain("0.42");
  expect(host.textContent).toContain("Unavailable");
  expect(host.textContent).not.toContain("Pending drafts");
});

const id = "f6dd1880-ce73-4820-bcab-b05504cffedf";
const reviewUrl = `https://arc.example/agent/review?id=${id}`;
function pending() {
  return {
    id,
    reviewUrl,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    draft: { kind: "perp", market: "SOL", side: "long", sizeUsd: "25" },
  };
}
function grant() {
  return Response.json({
    enabled: true,
    connected: true,
    scopes: ["perp:propose"],
    reviewOrigin: "https://arc.example",
  });
}
it("surfaces a newly proposed draft in integrations and trusts only API decisions", async () => {
  const item = pending();
  api
    .mockReset()
    .mockResolvedValueOnce(grant())
    .mockResolvedValueOnce(Response.json({ proposals: [] }))
    .mockResolvedValueOnce(Response.json({ proposals: [item] }))
    .mockResolvedValueOnce(Response.json({ proposals: [item] }))
    .mockResolvedValueOnce(
      Response.json({
        proposals: [],
        reviewed: [{ ...item, decision: "reject" }],
      }),
    );
  await show();
  await advance(15020);
  expect(host.querySelector("iframe")).toBeNull();
  const link = host.querySelector<HTMLAnchorElement>("article a");
  expect(link?.href).toBe(reviewUrl);
  expect(link?.target).toBe("_blank");
  expect(link?.rel).toBe("noopener noreferrer");
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://arc.example",
      data: { id, decision: "receipt" },
    }),
  );
  expect(host.textContent).not.toContain("Signed in Arc");
  expect(api).toHaveBeenCalledTimes(3);
  await advance(15020);
  expect(api).toHaveBeenCalledTimes(4);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await advance(20);
  expect(api).toHaveBeenCalledTimes(5);
  expect(host.textContent).toContain("Rejected in Arc");
  expect(host.querySelector("dialog")).toBeNull();
  expect(api.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
});

it("rejects off-origin or mismatched review URLs for both frames and links", async () => {
  api
    .mockReset()
    .mockResolvedValueOnce(grant())
    .mockResolvedValueOnce(
      Response.json({
        proposals: [
          {
            ...pending(),
            reviewUrl: reviewUrl.replace("arc.example", "arc.example.evil"),
          },
          { ...pending(), id: id.toUpperCase() },
        ],
      }),
    );
  await show();
  await advance(15);
  expect(host.textContent).toContain("Arc review unavailable");
  expect(host.querySelector("article a, article button, iframe")).toBeNull();
});

it("offers bot creation on a fresh account and requires a choice outside an agent chat", async () => {
  const create = vi.fn();
  const select = vi.fn();
  const renderPicker = (agents: { id: string; name: string }[]) =>
    act(async () => {
      root.render(
        <ArcAgentPicker agents={agents} agentId={undefined} onNewBot={create} onSelect={select} />,
      );
    });
  await renderPicker([]);
  await click();
  expect(create).toHaveBeenCalledOnce();
  await renderPicker([{ id: "a", name: "Alpha" }]);
  const picker = host.querySelector("select")!;
  expect(picker.value).toBe("");
  expect(select).not.toHaveBeenCalled();
  await act(async () => {
    picker.value = "a";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select).toHaveBeenCalledWith("a");
  expect(api).not.toHaveBeenCalled();
});

it("embeds only a verified pending review in private chat", async () => {
  api.mockReset().mockResolvedValueOnce(grant()).mockResolvedValueOnce(Response.json({proposals:[
    {...pending(), reviewUrl:"https://arc.example.evil/agent/review?id="+id},pending()]}));
  await act(async()=> root.render(<QueryClientProvider client={client}><ArcChatCard agentId="bot" /></QueryClientProvider>));
  await advance(20);
  await advance(20);
  expect(host.querySelector("iframe")?.src).toBe(reviewUrl);
  expect(host.textContent).toContain("Draft expires");
  api.mockImplementation(async () => Response.json({proposals:[{...pending(),expiresAt:new Date(0).toISOString()}]}));
  await advance(16000);
  expect(host.querySelector("iframe")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});
