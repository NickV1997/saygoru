// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ArcMarketAttachment, attachmentMarket } from "./arc-market-attachment";

const status = vi.hoisted(() => ({
  data: { connected: true, reviewOrigin: "https://arc.example" },
  isError: false,
}));
vi.mock("../../components/integrations/ArcConnection", () => ({
  useArcStatus: () => status,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: String.raw }),
}));
const market = { venue: "phoenix", symbol: "SOL", interval: "1h" } as const;
const start = "2026-01-01T12:00:00Z";
async function mount(view: "price" | "chart" = "price") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ArcMarketAttachment
        view={view}
        createdAt={start}
        agentId="a"
        attachmentId="m:0"
        market={{ ...market, ...{ chart: true } }}
      >
        Static chart
      </ArcMarketAttachment>,
    ),
  );
  return { host, unmount: () => act(async () => root.unmount()) };
}
afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
  document.body.replaceChildren();
  status.data.reviewOrigin = "https://arc.example";
});
it("only accepts enumerated publisher metadata on bot messages", () => {
  expect(
    attachmentMarket("bot", {
      name: "SOL-phoenix-1h",
      spec: { arcMarket: market },
    }),
  ).toBeNull();
  expect(attachmentMarket("user", { arcMarket: market })).toBeNull();
  expect(
    attachmentMarket("bot", {
      arcMarket: { ...market, url: "https://bad.test" },
    }),
  ).toBeNull();
  expect(attachmentMarket("bot", { arcMarket: market })).toEqual(market);
});
it("renders only the inline price and dismisses the entire attachment across remounts", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));
  const one = await mount();
  expect(one.host.querySelector("iframe")?.src).toBe(
    "https://arc.example/embed/market?view=price&venue=phoenix&symbol=SOL&interval=1h",
  );
  expect(one.host.querySelectorAll("button")).toHaveLength(1);
  await act(async () =>
    one.host
      .querySelector<HTMLButtonElement>('[aria-label="Close live price"]')!
      .click(),
  );
  expect(one.host.childElementCount).toBe(0);
  await one.unmount();
  const two = await mount();
  expect(two.host.querySelector("iframe")).toBeNull();
  expect(two.host.childElementCount).toBe(0);
  await two.unmount();
});
it("sizes the inline card only from its own trusted frame", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));
  const one = await mount();
  const frame = one.host.querySelector("iframe")!;
  const send = (height: number, origin = "https://arc.example", source = frame.contentWindow) =>
    window.dispatchEvent(new MessageEvent("message", {
      origin, source, data: { type: "arc:price-height", height },
    }));
  send(166);
  send(200, "https://other.example");
  send(201, undefined, window);
  send(9999);
  expect(frame.style.height).toBe("166px");
  expect(frame.parentElement?.classList.contains("border")).toBe(false);
  expect(one.host.querySelector("button")?.classList.contains("sr-only")).toBe(true);
  await one.unmount();
});
it("uses message time rather than mount time for the ten-minute deadline", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(start) + 599999);
  const one = await mount();
  expect(one.host.querySelector("iframe")).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1));
  expect(one.host.querySelector("iframe")).toBeNull();
  expect(one.host.childElementCount).toBe(0);
  await one.unmount();
  const two = await mount();
  expect(two.host.querySelector("iframe")).toBeNull();
  await two.unmount();
});
it("falls back to static plot for invalid origin", async () => {
  status.data.reviewOrigin = "https://arc.example/other";
  const view = await mount();
  expect(view.host.textContent).toBe("Static chart");
  await view.unmount();
});

it("mounts the chart only while the chip's dialog is open", async () => {
  const chart = await mount("chart");
  expect(chart.host.querySelector("iframe")).toBeNull();
  expect(chart.host.querySelector("button")?.textContent).toBe("SOL chart");
  expect(chart.host.querySelector("button svg")).not.toBeNull();
  expect(chart.host.querySelectorAll("button")).toHaveLength(1);
  expect(chart.host.querySelector("button img")?.getAttribute("src")).toBe(
    "/integrations/market/sol.png",
  );
  await act(async () => chart.host.querySelector("button")!.click());
  expect(
    document.querySelector('[role="dialog"] iframe')?.getAttribute("src"),
  ).toBe(
    "https://arc.example/embed/market?view=chart&venue=phoenix&symbol=SOL&interval=1h",
  );
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="Close chart"]')!
      .click(),
  );
  expect(document.querySelector("iframe")).toBeNull();
  await chart.unmount();
});
