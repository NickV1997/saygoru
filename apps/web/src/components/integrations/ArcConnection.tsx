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
import "./arc.css";

type Status = {
  enabled: boolean;
  connected: boolean;
  scopes: string[];
  expiresAt?: string | null;
  reviewOrigin?: string;
};

class ArcRequestError extends Error {
  constructor(readonly status: number) {
    super("Arc request failed");
  }
}

async function request<T>(
  agentId: string,
  signal: AbortSignal,
  action = "",
  body?: object,
): Promise<T> {
  const response = await fetch(`/api/arc/${encodeURIComponent(agentId)}${action}`, {
    method: body ? "POST" : "GET",
    headers: withSpaceHeaders(body ? { "Content-Type": "application/json" } : undefined),
    body: JSON.stringify(body),
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new ArcRequestError(response.status);
  // Mutation responses are not needed; only read fresh status into the query cache.
  if (body) return undefined as T;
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

export function ArcAgentPicker({
  agents,
  agentId,
  onSelect,
  onNewBot,
}: {
  agents: readonly { id: string; name: string }[];
  agentId: string | undefined;
  onSelect: (id: string) => void;
  onNewBot: () => void;
}) {
  return agents.length ? (
    <label className="flex flex-wrap items-center gap-3 text-sm font-medium">
      <Trans>Select a bot</Trans>
      <select
        className="min-w-0 flex-1 basis-36 rounded-lg border bg-background p-2"
        value={agentId ?? ""}
        onChange={(event) => onSelect(event.target.value)}
      >
        <option disabled value="">
          —
        </option>
        {agents.map((bot) => (
          <option key={bot.id} value={bot.id}>
            {bot.name}
          </option>
        ))}
      </select>
    </label>
  ) : (
    <Button onClick={onNewBot}>
      <Trans>New bot</Trans>
    </Button>
  );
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
  const keyInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action = useRef<AbortController | null>(null);
  useEffect(() => () => action.current?.abort(), []);
  const { data, refetch } = status;
  const review = Boolean(
    data?.connected && data.scopes.some((scope) => scope.endsWith(":propose")),
  );
  const list = useArcProposals(agentId, review);

  async function change(disconnect: boolean) {
    if (action.current) return;
    const apiKey = keyInput.current?.value.trim();
    if (!disconnect && !apiKey) {
      setError(t`Enter your Arc API key.`);
      keyInput.current?.focus();
      return;
    }
    if (keyInput.current) keyInput.current.value = "";
    const controller = new AbortController();
    action.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      await request(
        agentId,
        signal,
        disconnect ? "/disconnect" : "/connect",
        disconnect ? {} : { apiKey },
      );
      if (!signal.aborted) await refetch();
    } catch (cause) {
      if (!signal.aborted) {
        const code = cause instanceof ArcRequestError ? cause.status : 0;
        setError(
          !disconnect && [400, 401, 422].includes(code)
            ? t`Check your Arc API key and make sure you are signed in, then try again.`
            : code === 403
              ? t`Access denied. Check your permissions for this bot and Arc key.`
              : code === 429
                ? t`Too many requests. Wait a moment before trying again.`
                : t`Could not reach the Arc connection service. Try again.`,
        );
        void refetch();
      }
    } finally {
      action.current = null;
      setBusy(false);
    }
  }
  const locked = busy || status.isFetching;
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
      className="space-y-4 rounded-xl border border-border bg-card p-3 text-sm sm:p-4"
      data-testid="arc-connection"
    >
      <p className="flex items-center gap-2 font-semibold" role="status">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${data.connected ? "bg-[var(--arc-long)]" : "bg-muted-foreground"}`}
        />
        {data.connected ? <Trans>Connected to Arc</Trans> : <Trans>Not connected to Arc</Trans>}
      </p>
      <p className="text-muted-foreground">
        <Trans>Permissions apply only to this agent. It cannot sign or execute transactions.</Trans>
      </p>
      {data.connected ? (
        <div>
          <p className="font-medium">
            <Trans>Permissions</Trans>
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {permissions
              .filter(([scope]) => data.scopes.includes(scope))
              .map(([scope, label]) => (
                <li className="rounded-xl bg-muted px-2.5 py-1 text-xs" key={scope}>
                  {label}
                </li>
              ))}
          </ul>
        </div>
      ) : null}
      {review ? <ArcProposals list={list} origin={data.reviewOrigin} /> : null}
      {data.connected && data.scopes.includes("finance:read") ? (
        <>
          <ArcMarket agentId={agentId} request={request} />
          <ArcDiscoveryPanel agentId={agentId} />
        </>
      ) : null}
      {data.connected && data.expiresAt === null ? (
        <p>
          <Trans>Paired access lasts until revoked or replaced.</Trans>
        </p>
      ) : data.connected && data.expiresAt ? (
        <p>
          <Trans>Expires {new Date(data.expiresAt).toLocaleString()}</Trans>
        </p>
      ) : null}
      <form
        autoComplete="off"
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked) void change(data.connected);
        }}
      >
        {!data.connected && (
          <label className="block">
            <Trans>Arc API key</Trans>
            <span className="block text-muted-foreground">
              <Trans>New Settings keys expire 365 days after Arc issues them.</Trans>
            </span>
            <input
              ref={keyInput}
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              disabled={locked}
              required
              className="mt-2 block w-full rounded-lg border bg-background p-2"
            />
          </label>
        )}
        <Button type="submit" disabled={locked}>
          {data.connected ? <Trans>Disconnect</Trans> : <Trans>Connect Arc</Trans>}
        </Button>
      </form>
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
        <ProposalCard key={item.id} item={item} origin={origin} refresh={list.refetch} />
      ))}
      <div aria-live="polite" className="space-y-2">
        {list.data?.reviewed?.map((item) => (
          <ProposalCard key={item.id} item={item} origin={origin} refresh={list.refetch} />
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
  if (!("txSignature" in item) && (expired || Date.parse(expiresAt) <= Date.now())) return null;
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
      if (draft.slippageBps) fields.push([t`Slippage`, `${draft.slippageBps / 100}%`]);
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
    <article className="space-y-2 rounded-lg border bg-background p-3 tabular-nums">
      <dl>
        {fields.map(([label, value]) => (
          <div key={label} className="flex gap-2 justify-between">
            <dt className="max-w-[45%] shrink-0 text-muted-foreground">{label}</dt>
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
  // Arc may disallow framing or third-party cookies on a fresh install.
  // Refresh from the authenticated API, never a message from the new tab.
  useEffect(() => {
    const update = () => void refresh({ cancelRefetch: false });
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, [refresh]);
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
  return (
    <a className="underline" href={item.reviewUrl} target="_blank" rel="noopener noreferrer">
      <Trans>Open Arc in a new tab</Trans>
    </a>
  );
}

function ArcDiscoveryPanel({ agentId }: { agentId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        <Trans>Explore markets</Trans>
      </summary>
      {open && <ArcDiscovery agentId={agentId} />}
    </details>
  );
}

function ArcDiscovery({ agentId }: { agentId: string }) {
  const query = useQuery({
    queryKey: ["arc", agentId, "discovery"],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => arcDiscovery.parse(await request(agentId, signal, "/discovery")),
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
              <code className="break-all text-xs text-muted-foreground">{token.mint}</code>
            </li>
          )),
        },
        {
          heading: <Trans>Prediction markets · YES price</Trans>,
          rows: predictions?.map((m) => (
            <li className="flex justify-between gap-3 py-2" key={m.title}>
              <bdi>{m.title}</bdi>
              <span className="shrink-0">{m.yesPrice === null ? "—" : usd.format(m.yesPrice)}</span>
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

// Never accept review targets or approval decisions from chat text or postMessage.
export function ArcChatCard({ agentId }: { agentId: string }) {
  const status = useArcStatus(agentId);
  const origin = parseArcOrigin(status.data?.reviewOrigin);
  const enabled = Boolean(origin && !status.isError && status.data?.connected &&
    status.data.scopes.some(scope => scope.endsWith(":propose")));
  const list = useArcProposals(agentId, enabled);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!list.data?.proposals.length) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [list.data]);
  if (!enabled || list.isError) return null;
  const item = list.data?.proposals.find(p => Date.parse(p.expiresAt) > Math.max(now, Date.now()) &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.id) &&
    p.reviewUrl === `${origin}/agent/review?id=${p.id}`);
  if (!item) return null;
  return <details key={item.id} open className="pointer-events-auto mx-auto max-w-lg rounded-xl border bg-background p-3 shadow-lg">
    <summary className="cursor-pointer text-sm font-semibold"><Trans>Pending transaction · Review before signing</Trans></summary>
    <p className="text-xs">Draft expires {new Date(item.expiresAt).toLocaleString()} · {Math.max(0,Math.ceil((Date.parse(item.expiresAt)-Date.now())/1000))}s left. Signing may expire sooner.</p>
    <iframe title="Arc transaction review" src={item.reviewUrl} referrerPolicy="no-referrer"
      className="mt-2 h-[46dvh] w-full rounded-lg border-0" />
  </details>;
}
