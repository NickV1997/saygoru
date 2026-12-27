import type { XConnection } from "@saygoru/contracts";
import { Button, Input } from "@saygoru/ui-web";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type * as z from "zod";
import { useSpaceRpc } from "../lib/space-rpc";

const labels = {
  consumerKey: "Consumer Key",
  consumerKeySecret: "Consumer Key Secret",
  bearerToken: "Bearer Token",
};
const empty = { consumerKey: "", consumerKeySecret: "", bearerToken: "" };
const stateKey = "saygoru.x.oauth.state";
export function XAccountPage() {
  const rpc = useSpaceRpc();
  const [profile, setProfile] = useState<z.infer<typeof XConnection> | null>();
  const [editing, setEditing] = useState(false);
  const [keys, setKeys] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [signing, setSigning] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const callback = `${window.location.origin}/app/twitter`;
  const completion = useRef<Promise<z.infer<typeof XConnection>> | null>(null);
  const user = profile && "id" in profile ? profile : null;
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(location.search);
    if (params.has("code") || params.has("error")) {
      const expected = sessionStorage.getItem(stateKey);
      sessionStorage.removeItem(stateKey);
      window.history.replaceState(window.history.state, "", location.pathname);
      if (!expected || params.get("state") !== expected || !params.get("code")) {
        setError("X sign-in was cancelled or expired. You can start it again.");
      } else {
        completion.current = rpc.xAccount.finish({ code: params.get("code")!, state: expected });
      }
    }
    (completion.current ?? rpc.xAccount.status())
      .then((value) => {
        if (active) setProfile(value);
      })
      .catch(async (e) => {
        if (active) {
          setError(e instanceof Error ? e.message : "Could not load X.");
          setProfile(await rpc.xAccount.status().catch(() => null));
        }
      });
    return () => {
      active = false;
    };
  }, [rpc]);
  async function authorize(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const link = await rpc.xAccount.authorize({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        redirectUri: callback,
      });
      sessionStorage.setItem(stateKey, link.state);
      setClientSecret("");
      window.location.assign(link.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start sign-in.");
      setBusy(false);
    }
  }
  async function connect(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setProfile(await rpc.xAccount.connect(keys));
      setKeys(empty);
      setEditing(false);
      setSigning(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect to X.");
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    setBusy(true);
    setError("");
    try {
      await rpc.xAccount.disconnect();
      setProfile(null);
      setEditing(false);
      setKeys(empty);
    } catch {
      setError("Could not disconnect. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="integration-x h-dvh overflow-y-auto bg-background text-foreground">
      <div className="mx-auto max-w-xl space-y-6 px-5 py-8 sm:py-12">
        <Link to="/app" className="text-sm text-muted-foreground">
          ← Back to Saygoru
        </Link>
        <section className="space-y-5 rounded-2xl border border-border bg-card p-5 sm:p-7">
          <div className="flex items-center gap-4 border-b border-border pb-5">
            <img
              src="/integrations/x.svg"
              alt=""
              width={64}
              height={64}
              className="shrink-0 rounded-xl border border-border"
            />
            <div>
              <h1 className="text-2xl font-semibold">{user ? user.name : "X (Twitter)"}</h1>
              {user ? (
                <a
                  href={`https://x.com/${user.username}`}
                  className="text-sm text-muted-foreground"
                  target="_blank"
                  rel="noreferrer"
                >
                  @{user.username} ↗
                </a>
              ) : (
                <p className="text-sm text-muted-foreground">Posts and timelines</p>
              )}
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {profile === undefined ? (
            !error && <p>Loading account…</p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {user
                  ? "Connected. Your agents can fetch posts, read feeds, and publish when you ask."
                  : profile
                    ? "Public reads connected. Your agents can fetch posts and profile timelines by username."
                    : "Connect your X app to read public posts and profile timelines."}
              </p>
              {profile &&
                !editing &&
                (!user || user.authMode === "oauth2") &&
                (signing ? (
                  <form className="space-y-3" onSubmit={authorize}>
                    <p className="text-sm">
                      Enable OAuth 2.0 in your X app’s user authentication settings and register
                      this exact callback URL.
                    </p>
                    <code className="block break-all">{callback}</code>
                    <label className="block text-sm">
                      OAuth 2.0 Client ID
                      <Input
                        required
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                      />
                    </label>
                    <label className="block text-sm">
                      OAuth 2.0 Client Secret (for confidential apps)
                      <Input
                        type="password"
                        autoComplete="off"
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                      />
                    </label>
                    <Button type="submit" disabled={busy || !clientId.trim()}>
                      Continue to X
                    </Button>
                  </form>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm">
                      Authorize the account you want to publish as and read its personal following
                      feed.
                    </p>
                    <Button onClick={() => setSigning(true)}>
                      {user ? "Switch or renew X account" : "Sign in with X"}
                    </Button>
                  </div>
                ))}
              {editing ? (
                <form onSubmit={connect} className="space-y-4">
                  <p className="text-sm">
                    Enter the three credentials from your X developer app. Saygoru checks public
                    read access with the Bearer Token.{" "}
                    <a
                      className="underline"
                      href="https://console.x.com/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open X Developer Console ↗
                    </a>
                  </p>
                  {(Object.keys(labels) as Array<keyof typeof labels>).map((key) => (
                    <label key={key} className="block text-sm">
                      {labels[key]}
                      <Input
                        className="mt-1"
                        type="password"
                        autoComplete="off"
                        required
                        value={keys[key]}
                        onChange={(e) => setKeys({ ...keys, [key]: e.target.value })}
                      />
                    </label>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={busy || Object.values(keys).some((value) => !value.trim())}
                      type="submit"
                    >
                      {busy ? "Verifying…" : "Verify and connect"}
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditing(false);
                        setKeys(empty);
                        setError("");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setEditing(true);
                      setSigning(false);
                      setClientSecret("");
                    }}
                  >
                    {profile ? "Replace keys" : "Add account"}
                  </Button>
                  {profile && (
                    <Button variant="outline" disabled={busy} onClick={() => void disconnect()}>
                      Disconnect
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
