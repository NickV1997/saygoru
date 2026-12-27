import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@saygoru/ui-web";
import { useCallback, useEffect, useState } from "react";
import { rpc } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { disablePush, enablePush, type PushState, pushState } from "../lib/web-push";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/** Push notifications for this device: on, off, a test, and how to fix a blocked phone. */
export function NotificationSettings() {
  const { t } = useLingui();
  const [state, setState] = useState<PushState | "loading">("loading");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const refresh = useCallback(() => {
    void pushState()
      .then(setState)
      .catch(() => setState("unavailable"));
  }, []);
  useEffect(refresh, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNote("");
    try {
      await action();
    } catch (error) {
      setNote(errorText(error, t`Something went wrong. Try again.`));
    } finally {
      setBusy(false);
    }
  }

  const statusText: Record<PushState | "loading", string> = {
    loading: t`Checking…`,
    on: t`On for this device`,
    off: t`Off for this device`,
    blocked: t`Blocked`,
    unavailable: t`Not set up on this server`,
    unsupported: t`This browser can't receive push`,
    "needs-install": t`Add to Home Screen first`,
  };

  return (
    <div data-testid="notification-settings" className="space-y-8">
      <SettingsGroup title={<Trans>Push notifications</Trans>}>
        <SettingsRow
          label={
            <span>
              <Trans>This device</Trans>
              <span className="block text-[13px] text-muted-foreground">{statusText[state]}</span>
            </span>
          }
          control={
            state === "on" ? (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const { sent } = await rpc.push.test();
                      setNote(
                        sent
                          ? t`Sent. It should arrive in a few seconds.`
                          : t`No device took it. Turn notifications off and on again.`,
                      );
                    })
                  }
                >
                  <Trans>Send a test</Trans>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await disablePush();
                      refresh();
                    })
                  }
                >
                  <Trans>Turn off</Trans>
                </Button>
              </div>
            ) : state === "off" ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const next = await enablePush();
                    setState(next);
                    if (next === "on") await rpc.push.test();
                  })
                }
              >
                <Trans>Turn on</Trans>
              </Button>
            ) : null
          }
        >
          {state === "needs-install" ? (
            <p className="mt-1 text-[13px] text-muted-foreground">
              <Trans>
                On iPhone and iPad, notifications only work from the installed app. In Safari, tap
                Share, then Add to Home Screen, open Saygoru from your Home Screen, and come back
                here.
              </Trans>
            </p>
          ) : null}
          {state === "blocked" ? (
            <p className="mt-1 text-[13px] text-muted-foreground">
              <Trans>
                Notifications were turned off for this app. On iPhone, open Settings, then
                Notifications, then Saygoru Agent, and allow them. On a computer, use the lock icon
                in the address bar.
              </Trans>
            </p>
          ) : null}
          {note ? <p className="mt-1 text-[13px] text-muted-foreground">{note}</p> : null}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={<Trans>What you'll hear about</Trans>}>
        <div className="space-y-2 px-4 py-3 text-[13.5px] text-muted-foreground">
          <p>
            <Trans>
              Agent replies in your chats and group chats, questions an agent is waiting on you to
              answer, calls (and missed calls), when an agent needs you on its computer, and when a
              task fails.
            </Trans>
          </p>
          <p>
            <Trans>
              The chat you have open stays quiet. To mute one agent's replies, turn off "When it
              finishes or needs input" in its settings; it will still reach you for questions and
              calls.
            </Trans>
          </p>
          <p>
            <Trans>
              On iPhone, the app icon shows how many chats are unread. To keep alerts on screen
              until you tap them, set Banner Style to Persistent in iPhone Settings, Notifications,
              Saygoru Agent.
            </Trans>
          </p>
        </div>
      </SettingsGroup>
    </div>
  );
}
