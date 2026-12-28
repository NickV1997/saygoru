import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ArcPendingProposal,
  type ArcReviewedProposal,
  arcDiscovery,
} from "@saygoru/contracts";
import { parseArcOrigin } from "@saygoru/contracts/content-security-policy";
import { Button } from "@saygoru/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { withSpaceHeaders } from "../../lib/rpc";
import { ArcMarket } from "./ArcMarket";

type Status = {
  enabled: boolean;
  connected: boolean;
  scopes: string[];
  expiresAt?: string;
  reviewOrigin?: string;
};

async function request<T>(
  agentId: string,
  signal: AbortSignal,
  action = "",
  body?: object,
): Promise<T> {
  const response = await fetch(
    `/api/arc/${encodeURIComponent(agentId)}${action}`,
    {
      method: body ? "POST" : "GET",
      headers: withSpaceHeaders(
        body ? { "Content-Type": "application/json" } : undefined,
      ),
      body: JSON.stringify(body),
      signal,
      cache: "no-store",
      redirect: "error",
    },
  );
  if (!response.ok) throw new Error("Arc request failed");
  return response.json();
}

export function useArcStatus(agentId?: string) {
  return useQuery({
    queryKey: ["arc", agentId],
    enabled: Boolean(agentId),
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => request<Status>(agentId ?? "", signal),
  });
}

export function ArcConnection({
  agentId,
  status,
}: {
  agentId: string;
  status: ReturnType<typeof useArcStatus>;
}) {
  const { t } = useLingui();
  const permissions = [
    ["wallet:read", t`Read wallet`],
    ["transfer:propose", t`Propose transfers`],
    ["swap:propose", t`Propose swaps`],
    ["perp:propose", t`Propose perpetual trades`],
    ["prediction:propose", t`Propose prediction market trades`],
    [
      "finance:read",
      t`Read balances, USD values, transaction history, positions and unrealized P/L`,
    ],
  ] as const;
  const [scopes, setScopes] = useState<string[]>(["wallet:read"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pair, setPair] = useState<{ id: string; url: string } | null>(null);
  const action = useRef<AbortController | null>(null);
  useEffect(() => () => action.current?.abort(), []);
  const { data, refetch } = status;
  const review = Boolean(
    data?.connected && data.scopes.some((scope) => scope.endsWith(":propose")),
  );
  const list = useArcProposals(agentId, review);

  useEffect(() => {
    if (!pair) return;
    const controller = new AbortController();
    const { signal } = controller;
    let next: ReturnType<typeof setTimeout>;
    function stop(message: string) {
      controller.abort();
      clearTimeout(next);
      setPair(null);
      setError(message);
      void refetch();
    }
    const deadline = setTimeout(
      () => stop(t`Arc approval timed out. Try again.`),
      300_000,
    );
    async function poll() {
      try {
        const result = await request<{ connected: boolean }>(
          agentId,
          signal,
          "/poll",
          {
            id: pair?.id,
          },
        );
        if (signal.aborted) return;
        if (result.connected) stop("");
        else next = setTimeout(poll, 2000);
      } catch {
        if (!signal.aborted)
          stop(t`Arc approval failed or expired. Try again.`);
      }
    }
    next = setTimeout(poll, 2000);
    return () => {
      controller.abort();
      clearTimeout(next);
      clearTimeout(deadline);
    };
  }, [agentId, pair, refetch, t]);

  async function change(disconnect: boolean) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      if (disconnect) {
        await request(agentId, signal, "/disconnect", {});
        if (!signal.aborted) await refetch();
      } else {
        const result = await request<{ id: string; url: string }>(
          agentId,
          signal,
          "/start",
          {
            scopes,
          },
        );
        if (signal.aborted) return;
        const url = new URL(result.url);
        if (
          url.protocol !== "https:" &&
          !(
            url.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
          )
        )
          throw new Error("Invalid Arc URL");
        setPair(result);
        window.open(result.url, "_blank", "noopener,noreferrer");
      }
    } catch {
      if (!signal.aborted) {
        setError(t`Could not update the Arc connection. Try again.`);
        void refetch();
      }
    } finally {
      action.current = null;
      setBusy(false);
    }
  }
  const locked = busy || Boolean(pair) || status.isFetching;
  if (status.isError || !data)
    return (
      <div role="alert">
        <Trans>Could not check Arc status.</Trans>{" "}
        <Button onClick={() => void refetch()}>
          <Trans>Retry</Trans>
        </Button>
      </div>
    );
  return (
    <section
      className="space-y-4 rounded-xl border border-border p-4 text-sm"
      data-testid="arc-connection"
    >
      <p role="status">
        {data.connected ? (
          <Trans>Connected to Arc</Trans>
        ) : (
          <Trans>Not connected to Arc</Trans>
        )}
      </p>
      <p className="text-muted-foreground">
        <Trans>
          Permissions apply only to this agent. It cannot sign or execute
          transactions.
        </Trans>
      </p>
      <fieldset disabled={locked || data.connected} className="space-y-2">
        <legend className="mb-2 font-medium">
          <Trans>Permissions</Trans>
        </legend>
        {permissions.map(([scope, label]) => (
          <label key={scope} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={(data.connected ? data.scopes : scopes).includes(scope)}
              onChange={(event) =>
                setScopes(
                  event.target.checked
                    ? [...scopes, scope]
                    : scopes.filter((value) => value !== scope),
                )
              }
            />
            {label}
          </label>
        ))}
      </fieldset>
      {review ? <ArcProposals list={list} origin={data.reviewOrigin} /> : null}
      {data.connected && data.scopes.includes("finance:read") ? (
        <ArcMarket agentId={agentId} request={request} />
      ) : null}
      {data.connected && data.expiresAt ? (
        <p>
          <Trans>Expires {new Date(data.expiresAt).toLocaleString()}</Trans>
        </p>
      ) : null}
      {pair ? (
        <p role="status">
          <Trans>Waiting for approval.</Trans>{" "}
          <a
            className="underline"
            href={pair.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Trans>Open Arc</Trans>
          </a>
        </p>
      ) : (
        <Button
          disabled={locked || (!data.connected && !scopes.length)}
          onClick={() => void change(data.connected)}
        >
          {data.connected ? (
            <Trans>Disconnect</Trans>
          ) : (
            <Trans>Connect Arc</Trans>
          )}
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

type Proposal = ArcPendingProposal & { reviewUrl: string };
function useArcProposals(agentId: string, enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ["arc", agentId, "proposals", enabled],
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
    queryFn: ({ signal }) =>
      request<{ proposals: Proposal[]; reviewed?: ArcReviewedProposal[] }>(
        agentId,
        signal,
        "/proposals",
      ),
  });
}

function ArcProposals({
  list,
  origin,
}: {
  list: ReturnType<typeof useArcProposals>;
  origin: string | undefined;
}) {
  if (list.isError)
    return (
      <p role="alert">
        <Trans>Pending drafts unavailable.</Trans>
      </p>
    );
  return (
    <section className="space-y-2">
      <h3 className="font-medium">
        <Trans>Pending drafts</Trans>
      </h3>
      {list.data?.proposals.length === 0 ? (
        <p>
          <Trans>No pending drafts.</Trans>
        </p>
      ) : null}
      {list.data?.proposals.map((item) => (
        <ProposalCard
          key={item.id}
          item={item}
          origin={origin}
          refresh={list.refetch}
        />
      ))}
      <div aria-live="polite" className="space-y-2">
        {list.data?.reviewed?.map((item) => (
          <ProposalCard
            key={item.id}
            item={item}
            origin={origin}
            refresh={list.refetch}
          />
        ))}
      </div>
    </section>
  );
}

function ProposalCard({
  item,
  origin,
  refresh,
}: {
  item: Proposal | ArcReviewedProposal;
  origin: string | undefined;
  refresh: ReturnType<typeof useArcProposals>["refetch"];
}) {
  const { draft, expiresAt } = item;
  const { t } = useLingui();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);
  if (
    !("txSignature" in item) &&
    (expired || Date.parse(expiresAt) <= Date.now())
  )
    return null;
  const fields: [string, string][] = [];
  switch (draft.kind) {
    case "transfer":
      fields.push(
        [t`Transfer`, draft.amount],
        [t`Token mint`, draft.mint],
        [t`Recipient`, draft.recipient],
      );
      break;
    case "swap":
      fields.push(
        [t`Swap amount`, draft.amount],
        [t`From mint`, draft.inputMint],
        [t`To mint`, draft.outputMint],
      );
      if (draft.slippageBps)
        fields.push([t`Slippage`, `${draft.slippageBps / 100}%`]);
      break;
    case "perp":
      fields.push(
        [t`Perpetual market`, draft.market],
        [t`Side`, draft.side],
        [t`Size (USD)`, draft.sizeUsd],
      );
      break;
    case "prediction":
      fields.push(
        [t`Prediction market`, draft.marketId],
        [t`Outcome`, draft.outcome],
        [t`Amount (USD)`, draft.amountUsd],
      );
      break;
  }
  return (
    <article className="space-y-2 rounded-lg border p-3">
      <dl>
        {fields.map(([label, value]) => (
          <div key={label} className="flex gap-2 justify-between">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="break-all text-right">{value}</dd>
          </div>
        ))}
      </dl>
      {"decision" in item ? (
        <strong>
          {"txSignature" in item ? (
            <>
              <span>
                {item.decision === "confirmed"
                  ? t`Confirmed`
                  : item.decision === "failed"
                    ? t`Failed`
                    : t`Submitted · Confirmation pending`}
              </span>
              <a
                className="block underline"
                href={`https://explorer.solana.com/tx/${item.txSignature}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Trans>View on Solana Explorer</Trans>
              </a>
            </>
          ) : item.decision === "reject" ? (
            <Trans>Rejected in Arc</Trans>
          ) : (
            <Trans>Signed in Arc · No transaction sent</Trans>
          )}
        </strong>
      ) : (
        <>
          <p>
            <Trans>Expires {new Date(expiresAt).toLocaleString()}</Trans>
          </p>
          <ArcReview item={item} origin={origin} refresh={refresh} />
        </>
      )}
    </article>
  );
}

function ArcReview({
  item,
  origin,
  refresh,
}: {
  item: Proposal;
  origin: string | undefined;
  refresh: ReturnType<typeof useArcProposals>["refetch"];
}) {
  const { t } = useLingui();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  // Only the authenticated proposals endpoint establishes a decision, never frame events.
  useEffect(() => {
    if (!open) return;
    const update = () => void refresh({ cancelRefetch: false });
    const timer = window.setInterval(update, 3000);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [open, refresh]);
  const trusted = parseArcOrigin(origin);
  if (
    !trusted ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id) ||
    item.reviewUrl !== `${trusted}/agent/review?id=${item.id}`
  ) {
    return (
      <p role="alert">
        <Trans>Arc review unavailable.</Trans>
      </p>
    );
  }
  const fallback = (
    <a
      className="underline"
      href={item.reviewUrl}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Trans>Open Arc in a new tab</Trans>
    </a>
  );
  if (
    trusted === window.location.origin ||
    typeof HTMLDialogElement === "undefined" ||
    !HTMLDialogElement.prototype.showModal
  )
    return fallback;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Trans>Review in Arc</Trans>
      </Button>
      {fallback}
      <dialog
        ref={dialog}
        aria-label={t`Review in Arc`}
        className="m-auto w-[min(96vw,36rem)] rounded-xl bg-background text-foreground backdrop:bg-black/60"
        onClose={() => {
          setOpen(false);
          void refresh();
        }}
      >
        {open && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 p-3">
              <bdi className="break-all">{trusted}</bdi>
              {fallback}
              <Button type="button" onClick={() => dialog.current?.close()}>
                <Trans>Close</Trans>
              </Button>
            </div>
            <iframe
              title={t`Review in Arc`}
              className="h-[70dvh] w-full"
              src={item.reviewUrl}
              sandbox="allow-scripts allow-same-origin allow-forms"
              referrerPolicy="no-referrer"
            />
          </>
        )}
      </dialog>
    </div>
  );
}

export function ArcChat({ agentId }: { agentId: string }) {
  const status = useArcStatus(agentId);
  const [open, setOpen] = useState(false);
  const data = status.data;
  const review = Boolean(
    data?.connected && data.scopes.some((s) => s.endsWith(":propose")),
  );
  const list = useArcProposals(agentId, review && !status.isError);
  if (status.isError || !data?.enabled) return null;
  const read = data.connected && data.scopes.includes("finance:read");
  const count =
    list.data?.proposals.filter(
      (item) => Date.parse(item.expiresAt) > Date.now(),
    ).length ?? 0;
  return (
    <section className="pointer-events-auto mx-auto max-w-3xl rounded-t-xl border bg-background px-4 py-2 text-sm">
      <button
        type="button"
        className="w-full text-left font-medium"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {!data.connected ? (
          <Trans>Connect Arc</Trans>
        ) : !read && !review ? (
          <Trans>Manage Arc</Trans>
        ) : read && review ? (
          <Trans>Arc · Markets and drafts</Trans>
        ) : read ? (
          <Trans>Arc · Markets</Trans>
        ) : (
          <Trans>Arc · Review drafts</Trans>
        )}
        {review && !list.isError && count > 0 ? (
          <span className="ml-2" aria-live="polite">
            <Trans>{count} pending</Trans>
          </span>
        ) : null}
      </button>
      {!read && !review ? (
        <div hidden={!open} className="max-h-[45dvh] overflow-y-auto py-3">
          <ArcConnection agentId={agentId} status={status} />
        </div>
      ) : (
        open && (
          <div className="max-h-[45dvh] space-y-3 overflow-y-auto py-3">
            {review && <ArcProposals list={list} origin={data.reviewOrigin} />}
            {read && (
              <>
                <ArcMarket agentId={agentId} request={request} />
                <ArcDiscovery agentId={agentId} />
              </>
            )}
          </div>
        )
      )}
    </section>
  );
}

function ArcDiscovery({ agentId }: { agentId: string }) {
  const query = useQuery({
    queryKey: ["arc", agentId, "discovery"],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      arcDiscovery.parse(await request(agentId, signal, "/discovery")),
  });
  if (query.isError)
    return (
      <p role="alert">
        <Trans>Markets unavailable.</Trans>
      </p>
    );
  if (!query.data)
    return (
      <p role="status">
        <Trans>Loading markets…</Trans>
      </p>
    );
  const { tokens, predictions } = query.data;
  const usd = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumSignificantDigits: 6,
  });
  return (
    <>
      {[
        {
          heading: <Trans>Verified tokens</Trans>,
          rows: tokens?.map((token) => (
            <li key={token.mint} className="py-2">
              <div className="flex justify-between gap-3">
                <bdi>{token.symbol}</bdi>
                {token.priceUsd === null ? "—" : usd.format(token.priceUsd)}
              </div>
              <code className="break-all text-xs text-muted-foreground">
                {token.mint}
              </code>
            </li>
          )),
        },
        {
          heading: <Trans>Prediction markets · YES price</Trans>,
          rows: predictions?.map((m) => (
            <li className="flex justify-between gap-3 py-2" key={m.title}>
              <bdi>{m.title}</bdi>
              <span className="shrink-0">
                {m.yesPrice === null ? "—" : usd.format(m.yesPrice)}
              </span>
            </li>
          )),
        },
      ].map(({ heading, rows }, i) => (
        <details key={i}>
          <summary className="cursor-pointer font-medium">{heading}</summary>
          {!rows ? (
            <Trans>Unavailable</Trans>
          ) : rows.length ? (
            <ul className="divide-y">{rows}</ul>
          ) : (
            <Trans>No results</Trans>
          )}
        </details>
      ))}
    </>
  );
}
