import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@saygoru/ui-web";
import { BellRing, X } from "lucide-react";
import { useEffect, useState } from "react";
import { rpc } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { enablePush, type PushState, pushState } from "../lib/web-push";

const DISMISSED_KEY = "saygoru.pushPrompt.dismissedAt";
/** A dismissed prompt asks again after this long. */
const ASK_AGAIN_MS = 14 * 24 * 60 * 60 * 1000;

function dismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(at) && Date.now() - at < ASK_AGAIN_MS;
  } catch {
    return false;
  }
}

/**
 * Asks once to turn on notifications for this device, since iOS only lets a tap start it.
 * On an iPhone Safari tab it explains the Home Screen step instead.
 */
export function PushPrompt({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useLingui();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (dismissedRecently()) return;
    let live = true;
    // Let the app settle before asking.
    const timer = setTimeout(() => {
      void pushState()
        .then((next) => {
          if (live) setState(next);
        })
        .catch(() => undefined);
    }, 2_500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  if (state !== "off" && state !== "needs-install") return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      // Private mode: it asks again next time.
    }
    setState(null);
  };

  async function turnOn() {
    setBusy(true);
    setProblem("");
    try {
      const next = await enablePush();
      if (next === "on") {
        await rpc.push.test().catch(() => undefined);
        setState(null);
      } else if (next === "blocked") {
        setState(null);
        onOpenSettings();
      } else {
        setState(next);
      }
    } catch (error) {
      setProblem(errorText(error, t`Couldn't turn on notifications.`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={t`Notifications`}
      data-testid="push-prompt"
      className="fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-50 mx-auto flex max-w-[440px] items-start gap-3 rounded-2xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg sm:inset-x-auto sm:right-5 sm:bottom-5"
    >
      <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-primary/15 text-primary">
        <BellRing className="size-[18px]" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-[14px] font-medium">
          <Trans>Let your agents reach you</Trans>
        </p>
        <p className="text-[13px] leading-snug text-muted-foreground">
          {state === "needs-install" ? (
            <Trans>
              On iPhone, notifications need the Home Screen app: tap Share, then Add to Home Screen,
              and open Saygoru from there.
            </Trans>
          ) : (
            <Trans>
              Get replies, questions and calls on your lock screen, even when the app is closed.
            </Trans>
          )}
        </p>
        {problem ? <p className="text-[13px] text-destructive">{problem}</p> : null}
        {state === "off" ? (
          <div className="flex gap-2 pt-0.5">
            <Button size="sm" disabled={busy} onClick={() => void turnOn()}>
              {busy ? <Trans>Turning on…</Trans> : <Trans>Turn on notifications</Trans>}
            </Button>
            <Button size="sm" variant="ghost" onClick={dismiss}>
              <Trans>Not now</Trans>
            </Button>
          </div>
        ) : null}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={t`Dismiss`} onClick={dismiss}>
        <X aria-hidden />
      </Button>
    </section>
  );
}
