import type { FinanceStatus } from "@saygoru/contracts";
import { Button } from "@saygoru/ui-web";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSpaceRpc } from "../lib/space-rpc";

const field =
  "mt-1 focus-visible:outline-2 focus-visible:outline-ring w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground";
const panel = "space-y-4 rounded-2xl border border-border bg-card p-5 sm:p-6";
export function FinancePage() {
  const client = useSpaceRpc();
  const api = useMemo(() => client.finance, [client]);
  const [status, setStatus] = useState<FinanceStatus | null>(null);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [environment, setEnvironment] = useState<"sandbox" | "production">("sandbox");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [url, setUrl] = useState("");
  const [accountList, setAccountList] = useState<
    Record<string, Awaited<ReturnType<typeof api.accounts>>>
  >({});
  useEffect(() => {
    let active = true;
    api
      .status()
      .then((s) => {
        if (active) {
          setStatus(s);
          setEnvironment(s.environment ?? "sandbox");
        }
        // Ask Plaid which banks need a fresh sign-in; the page stays usable if this fails.
        if (s.institutions.length)
          api
            .check()
            .then((checked) => {
              if (active) setStatus(checked);
            })
            .catch(() => {});
      })
      .catch(() => {
        if (active) setError("Could not load finance settings.");
      });
    return () => {
      active = false;
    };
  }, [api]);
  useEffect(() => {
    if (!status?.pending) return;
    const reconnecting = status.reconnecting;
    let mounted = true;
    let checking = false;
    async function checkLink() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        if (await api.finish()) {
          const next = await api.status();
          if (mounted) {
            setStatus(next);
            setUrl("");
            setNotice(reconnecting ? "Institution reconnected." : "Institution linked.");
          }
        }
      } catch (e) {
        if (mounted) setError(e instanceof Error ? e.message : "Could not check the Plaid link.");
      } finally {
        checking = false;
      }
    }
    void checkLink();
    window.addEventListener("focus", checkLink);
    document.addEventListener("visibilitychange", checkLink);
    return () => {
      mounted = false;
      window.removeEventListener("focus", checkLink);
      document.removeEventListener("visibilitychange", checkLink);
    };
  }, [api, status?.pending, status?.reconnecting]);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
      setStatus(await api.status());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to complete this request.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="integration-plaid h-dvh overflow-y-auto bg-background text-foreground">
      <div className="mx-auto max-w-2xl space-y-5 px-4 py-8 sm:py-12">
        <Link className="text-sm text-muted-foreground hover:text-foreground" to="/app">
          ← Back to Saygoru
        </Link>
        <header className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-6 sm:p-7">
          <img src="/integrations/plaid.png" alt="" width={64} height={64} className="shrink-0" />
          <div>
            <p className="text-sm font-medium text-primary">Plaid</p>
            <h1 className="text-3xl font-semibold tracking-tight">Finance</h1>
          </div>
        </header>
        {error && (
          <p role="alert" className="rounded-lg border border-destructive p-3">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-border p-3">
            {notice}
          </p>
        )}
        {!status ? (
          <Button disabled={busy} onClick={() => void act(async () => {})}>
            {error ? "Retry" : "Loading…"}
          </Button>
        ) : (
          <>
            <section className={panel}>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-medium">Plaid credentials</h2>
                  {status.environment && (
                    <p className="text-sm capitalize text-muted-foreground">{status.environment}</p>
                  )}
                </div>
                {status.environment && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    aria-expanded={editingCredentials}
                    aria-controls="plaid-credentials-form"
                    onClick={() => {
                      setEnvironment(status.environment ?? "sandbox");
                      setClientId("");
                      setSecret("");
                      setEditingCredentials(!editingCredentials);
                    }}
                  >
                    {editingCredentials ? "Close" : "Edit credentials"}
                  </Button>
                )}
              </div>
              <div
                id="plaid-credentials-form"
                className="space-y-4"
                hidden={Boolean(status.environment) && !editingCredentials}
              >
                {!status.environment && (
                  <p className="text-sm text-muted-foreground">
                    Use Sandbox for test accounts. Choose Production to connect real institutions.
                  </p>
                )}
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(async () => {
                      await api.configure({ clientId, secret, environment });
                      setSecret("");
                      setClientId("");
                      setUrl("");
                      setEditingCredentials(false);
                      setNotice("Plaid credentials saved.");
                    });
                  }}
                >
                  <label className="block">
                    Environment
                    <select
                      className={field}
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value as typeof environment)}
                    >
                      <option value="sandbox">Sandbox</option>
                      <option value="production">Production</option>
                    </select>
                  </label>
                  <label className="block">
                    Client ID
                    <input
                      className={field}
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                    />
                  </label>
                  <label className="block">
                    Secret
                    <input
                      className={field}
                      required
                      type="password"
                      autoComplete="new-password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                    />
                  </label>
                  <Button disabled={busy} type="submit">
                    {status.environment ? "Update credentials" : "Save credentials"}
                  </Button>
                </form>
                {status.environment && !status.institutions.length && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await api.forget();
                        setEditingCredentials(false);
                        setClientId("");
                        setSecret("");
                        setEnvironment("sandbox");
                        setUrl("");
                        setAccountList({});
                      })
                    }
                  >
                    Forget credentials
                  </Button>
                )}
              </div>
            </section>
            {status.environment && (
              <>
                <section className={panel}>
                  <h2 className="text-xl font-medium">Banks & credit cards</h2>
                  {status.institutions.length === 0 && (
                    <p className="text-sm text-muted-foreground">No institutions linked yet.</p>
                  )}
                  {status.institutions.map((i) => (
                    <div key={i.id} className="space-y-2 border-b border-border pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong>{i.name}</strong>
                        {i.login && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs ${
                              i.login === "required"
                                ? "border-destructive text-destructive"
                                : "border-border text-muted-foreground"
                            }`}
                          >
                            {i.login === "required" ? "Needs sign-in" : "Login expiring soon"}
                          </span>
                        )}
                      </div>
                      {i.login === "required" && (
                        <p className="text-sm text-muted-foreground">
                          {i.name} stopped syncing until you sign in again. Your accounts and agent
                          access stay as they are.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {(i.login || status.reconnecting === i.id) &&
                          (status.reconnecting === i.id && url ? (
                            <a
                              className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Sign in with Plaid ↗
                            </a>
                          ) : (
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  const link = await api.reconnect({ id: i.id });
                                  setUrl(link.url);
                                })
                              }
                            >
                              {status.reconnecting === i.id ? "Resume sign-in" : "Reconnect"}
                            </Button>
                          ))}
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              const list = await api.accounts({ id: i.id });
                              setAccountList((prev) => ({ ...prev, [i.id]: list }));
                            })
                          }
                        >
                          View accounts
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm(`Disconnect ${i.name} from Saygoru?`))
                              void act(async () => {
                                await api.unlink({ id: i.id });
                                setAccountList((prev) => {
                                  const next = { ...prev };
                                  delete next[i.id];
                                  return next;
                                });
                              });
                          }}
                        >
                          Disconnect
                        </Button>
                      </div>
                      {accountList[i.id]?.map((a, index) => (
                        <div key={index} className="flex flex-wrap justify-between gap-2 text-sm">
                          <span>
                            {a.name} {a.mask && `••${a.mask}`}
                          </span>
                          <span>
                            {a.balance === null
                              ? "Balance unavailable"
                              : `${a.balance.toLocaleString()} ${a.currency ?? ""}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-3">
                    {url && !status.reconnecting ? (
                      <a
                        className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open Plaid ↗
                      </a>
                    ) : (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            const link = await api.start();
                            setUrl(link.url);
                          })
                        }
                      >
                        {status.pending && !status.reconnecting
                          ? "Resume bank link"
                          : "Link an institution"}
                      </Button>
                    )}
                    {status.pending && (
                      <Button
                        disabled={busy}
                        variant="outline"
                        onClick={() =>
                          void act(async () => {
                            setUrl("");
                            const done = await api.finish();
                            setNotice(
                              done
                                ? status.reconnecting
                                  ? "Institution reconnected."
                                  : "Institution linked."
                                : "Plaid hasn’t reported a completed link yet. Finish in Plaid, then check again.",
                            );
                          })
                        }
                      >
                        {status.reconnecting ? "I’ve signed in" : "Finish linking"}
                      </Button>
                    )}
                  </div>
                  {status.pending && (
                    <p className="text-sm text-muted-foreground">
                      {status.reconnecting
                        ? "Sign in to your bank in Plaid, then return here. Saygoru checks automatically when you come back."
                        : "Complete the connection in Plaid, then return here and select Finish linking."}
                    </p>
                  )}
                </section>
                <section className={panel}>
                  <h2 className="text-xl font-medium">Agent access</h2>
                  <p className="text-sm text-muted-foreground">
                    Give your finance assistant detailed access to review transactions, balances and
                    available credit card bills. Give your general assistant summary access so it
                    can ask for spending by category and currency.
                  </p>
                  {status.agents.length === 0 && <p>Create an agent in Saygoru to grant access.</p>}
                  {status.agents.map((b) => (
                    <label key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                      {b.name}
                      <select
                        className={`${field} sm:max-w-52`}
                        value={b.role}
                        disabled={busy}
                        onChange={(e) => {
                          const role = e.target.value as typeof b.role;
                          void act(async () => {
                            await api.authorize({ botId: b.id, role });
                          });
                        }}
                      >
                        <option value="none">No access</option>
                        <option value="summary">Spending summary</option>
                        <option value="details">Detailed read access</option>
                      </select>
                    </label>
                  ))}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
