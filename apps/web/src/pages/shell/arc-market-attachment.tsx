import { useLingui } from "@lingui/react/macro";
import { ArcMarketInput } from "@saygoru/contracts";
import { parseArcOrigin } from "@saygoru/contracts/content-security-policy";
import { Button } from "@saygoru/ui-web";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useArcStatus } from "../../components/integrations/ArcConnection";

// Only the Arc tool publisher may set this top-level chart field. Never infer it from plot spec/name.
export function attachmentMarket(role: string, block: object) {
  if (
    role !== "bot" ||
    !Object.hasOwn(block, "arcMarket") ||
    !("arcMarket" in block)
  )
    return null;
  const result = ArcMarketInput.safeParse(block.arcMarket);
  return result.success ? result.data : null;
}

const ttl = 600_000;
function live(createdAt: string) {
  const age = Date.now() - Date.parse(createdAt);
  return age >= 0 && age < ttl;
}

export function ArcMarketAttachment({
  agentId,
  market,
  createdAt,
  attachmentId,
  children,
  view = "price",
}: {
  agentId: string;
  market: ArcMarketInput;
  createdAt: string;
  attachmentId: string;
  children: ReactNode;
  view?: "price" | "chart";
}) {
  const status = useArcStatus(agentId);
  const origin = parseArcOrigin(status.data?.reviewOrigin);
  return origin &&
    origin !== window.location.origin &&
    status.data?.connected &&
    !status.isError ? (
    <MarketViews
      origin={origin}
      view={view}
      market={market}
      attachmentId={attachmentId}
      createdAt={createdAt}
    />
  ) : (
    children
  );
}

function MarketViews({
  view,
  origin,
  market,
  attachmentId,
  createdAt,
}: {
  view: "price" | "chart";
  origin: string;
  market: ArcMarketInput;
  attachmentId: string;
  createdAt: string;
}) {
  const { t } = useLingui();
  const key = `arc-${view}-dismissed:${attachmentId}`;
  const [visible, setVisible] = useState(() => {
    try {
      return (
        live(createdAt) &&
        sessionStorage.getItem(key) === null
      );
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!visible) return;
    const check = () => {
      if (!live(createdAt)) setVisible(false);
    };
    const timeout = window.setTimeout(
      check,
      Math.max(0, Date.parse(createdAt) + ttl - Date.now()),
    );
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [visible, createdAt]);
  const priceFrame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!visible || view !== "price") return;
    const resize = (event: MessageEvent) => {
      const frame = priceFrame.current;
      if (!frame || event.origin !== origin || event.source !== frame.contentWindow) return;
      const { type, height } = event.data ?? {};
      if (type === "arc:price-height" && Number.isInteger(height) && height > 0 && height <= 800) {
        frame.style.height = `${height}px`;
      }
    };
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, [visible, origin, view]);
  const label = market.symbol + (market.venue === "phoenix" ? "-PERP" : "");
  if (!visible || !live(createdAt)) return null;
  return (
    <div className="relative my-2 w-full min-w-0 max-w-2xl [container-type:inline-size]">
      <Button
        className="sr-only focus:not-sr-only focus:absolute focus:right-0"
        variant="ghost"
        size="icon-sm"
        aria-label={view === "price" ? t`Close live price` : t`Close chart`}
        onClick={() => {
          try {
            sessionStorage.setItem(key, "1");
          } catch {
            /* Storage disabled mid-session. */
          }
          setVisible(false);
        }}
      >
        <X />
      </Button>
      <iframe
        ref={view === "price" ? priceFrame : undefined}
        title={
          view === "price" ? t`${label} live price` : t`${label} market chart`
        }
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        src={`${origin}/embed/market?${new URLSearchParams({ view, venue: market.venue, symbol: market.symbol, interval: market.interval })}`}
        className={
          view === "price"
            ? "pointer-events-none block h-56 w-full rounded-[clamp(25.08px,8.36cqw,33.44px)] border-0 bg-transparent [color-scheme:dark]"
            : "block h-[42rem] w-full rounded-xl border-0 [color-scheme:dark]"
        }
      />
    </div>
  );
}
