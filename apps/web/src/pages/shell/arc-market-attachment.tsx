import { useLingui } from "@lingui/react/macro";
import { ArcMarketInput } from "@saygoru/contracts";
import { parseArcOrigin } from "@saygoru/contracts/content-security-policy";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@saygoru/ui-web";
import { ChevronDown, X } from "lucide-react";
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
  const key = `arc-price-dismissed:${attachmentId}`;
  const [visible, setVisible] = useState(() => {
    try {
      return (
        view === "price" &&
        live(createdAt) &&
        sessionStorage.getItem(key) === null
      );
    } catch {
      return false;
    }
  });
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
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
    if (!visible) return;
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
  }, [visible, origin]);
  const label = market.symbol + (market.venue === "phoenix" ? "-PERP" : "");
  const frame = (view: "price" | "chart") => (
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
          ? "block h-56 w-full rounded-[clamp(25.08px,8.36cqw,33.44px)] border-0 bg-transparent [color-scheme:dark]"
          : "min-h-0 w-full flex-1 rounded-xl border-0"
      }
    />
  );
  if (view === "price") {
    if (!visible || !live(createdAt)) return null;
    return (
      <div className="relative my-2 w-full min-w-0 max-w-2xl [container-type:inline-size]">
        <Button
          className="sr-only focus:not-sr-only focus:absolute focus:right-0"
          variant="ghost"
          size="icon-sm"
          aria-label={t`Close live price`}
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
        {frame("price")}
      </div>
    );
  }
  return (
    <div className="my-2">
      <Button
        ref={chip}
        variant="outline"
        aria-haspopup="dialog"
        aria-label={t`Open ${market.symbol} chart (${label}, ${market.interval})`}
        onClick={() => setOpen(true)}
      >
        <img
          alt=""
          className="size-6 rounded-full"
          src={`/integrations/market/${{ SOL: "sol.png", BTC: "btc.png", ETH: "eth.svg" }[market.symbol]}`}
        />
        {t`${market.symbol} chart`}
        <ChevronDown aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          initialFocus={close}
          finalFocus={chip}
          className="flex h-dvh w-screen max-w-none flex-col gap-3 overflow-hidden rounded-none pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[max(1rem,env(safe-area-inset-top))] sm:max-w-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-3">
            <DialogTitle>
              {label} · {market.interval}
            </DialogTitle>
            <DialogClose
              ref={close}
              aria-label={t`Close chart`}
              render={<Button variant="ghost" size="icon" />}
            >
              <X />
            </DialogClose>
          </div>
          {open && frame("chart")}
        </DialogContent>
      </Dialog>
    </div>
  );
}
