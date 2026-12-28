// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArcAgentPicker, ArcConnection, useArcStatus } from "./ArcConnection";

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
const pair = {
  url: "https://arc.example/agent/connect?id=ae6edb1c-e525-47e4-a779-e04c8c494c99",
  id: "ae6edb1c-e525-47e4-a779-e04c8c494c99",
};
const host = document.createElement("div");
let root: Root;
let client: QueryClient;
function Card({ id }: { id: string }) {
  const status = useArcStatus(id);
  return status.data ? (
    <ArcConnection key={id} agentId={id} status={status} />
  ) : null;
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
  root = createRoot(host);
  client = new QueryClient();
  api
    .mockResolvedValueOnce(Response.json(disconnected))
    .mockResolvedValueOnce(Response.json(pair));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

it("requests only selected scopes, refreshes the grant and disconnects this agent", async () => {
  api
    .mockResolvedValueOnce(Response.json({ connected: false }))
    .mockResolvedValueOnce(Response.json({ connected: true }))
    .mockResolvedValueOnce(
      Response.json({
        enabled: true,
        connected: true,
        scopes: ["swap:propose"],
        expiresAt: "2030-01-01T00:00:00Z",
      }),
    )
    .mockResolvedValueOnce(Response.json({ proposals: [] }))
    .mockResolvedValueOnce(Response.json({ connected: false }))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  expect(host.querySelectorAll("input")).toHaveLength(6);
  expect(host.querySelectorAll("input")[5]?.checked).toBe(false);
  await click(0);
  expect(host.querySelector("button")?.disabled).toBe(true);
  await click(2);
  await click();
  expect(api).toHaveBeenCalledWith(
    "/api/arc/a%3A1/start",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ scopes: ["swap:propose"] }),
    }),
  );
  expect(open).toHaveBeenCalledWith(pair.url, "_blank", "noopener,noreferrer");
  expect(host.textContent).toContain(pair.id);
  await advance(4010);
  expect(api).toHaveBeenCalledWith(
    "/api/arc/a%3A1/poll",
    expect.objectContaining({
      body: '{"id":"ae6edb1c-e525-47e4-a779-e04c8c494c99"}',
    }),
  );
  expect(host.textContent).toContain("Expires");
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  await click();
  await advance(10);
  expect(api).toHaveBeenCalledWith(
    "/api/arc/a%3A1/disconnect",
    expect.objectContaining({ method: "POST", body: "{}" }),
  );
  expect(host.textContent).toContain("Not connected");
});

it("never overlaps polls and aborts a stalled request at five minutes", async () => {
  api
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  await click();
  await advance(299999);
  expect(api).toHaveBeenCalledTimes(3);
  const signal = api.mock.calls[2]?.[1].signal;
  expect(signal.aborted).toBe(false);
  await advance(1);
  expect(signal.aborted).toBe(true);
  expect(host.textContent).toContain("timed out");
});
it("drops the previous agent's poll and choices on an agent switch", async () => {
  api
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  await click(4);
  await click();
  await advance(2000);
  await show("other");
  expect(api.mock.calls[2]?.[1].signal.aborted).toBe(true);
  expect(api.mock.calls[3]?.[0]).toBe("/api/arc/other");
  expect(host.querySelectorAll("input")[4]?.checked).toBe(false);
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
    positions: [{ side: "long", size: "2", entry: 95 }],
  };
  const details = await openMarket(Promise.resolve(Response.json(market)));
  api.mockRejectedValueOnce(new Error("offline"));
  await advance(10);
  expect(api.mock.calls[1]?.[0]).toBe(
    "/api/arc/a%3A1/market?venue=spot&symbol=SOL&interval=1h",
  );
  expect(details.textContent).toContain("5.00%");
  expect(details.textContent).toContain("42 SOL");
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
  await advance(30000);
  expect(api).toHaveBeenCalledTimes(3);
});

it("cancels pending market requests and rejects data for another venue", async () => {
  const details = await openMarket(new Promise(() => {}));
  api.mockResolvedValueOnce(
    Response.json({
      venue: "spot",
      symbol: "SOL",
      interval: "1h",
      candles: [],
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
  expect(api.mock.calls.every(([, options]) => options.method === "GET")).toBe(
    true,
  );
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

it.each([
  pair.url.replace("arc.example", "arc.example.evil"),
  `${pair.url}&redirect=https://example.org`,
  pair.url.replace("connect", "review"),
])("never navigates to an unexpected pairing URL: %s", async (url) => {
  api
    .mockReset()
    .mockResolvedValueOnce(Response.json(disconnected))
    .mockResolvedValueOnce(Response.json({ ...pair, url }))
    .mockResolvedValueOnce(Response.json(disconnected));
  await show();
  await click();
  expect(open).not.toHaveBeenCalled();
  expect(host.querySelector("a")).toBeNull();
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
