import { Trans, useLingui } from "@lingui/react/macro";
import type { SaygoruDesktopDevice, UserDeviceSummary } from "@saygoru/contracts";
import { Button, Label, Switch } from "@saygoru/ui-web";
import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { desktopBridge } from "../lib/desktop";
import { downloadTeamEnrollment, listUserDevices, removeUserDevice } from "../lib/user-devices";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

export function ComputerDeviceSettings() {
  const { t } = useLingui();
  const desktop = desktopBridge()?.device;
  const [devices, setDevices] = useState<UserDeviceSummary[]>([]);
  const [thisComputer, setThisComputer] = useState<SaygoruDesktopDevice | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const switchId = useId();
  const [available, setAvailable] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<"darwin" | "linux">("linux");
  const [downloaded, setDownloaded] = useState(false);

  const load = useCallback(async () => {
    const [listed, local] = await Promise.all([
      listUserDevices().catch(() => null),
      desktop?.state().catch(() => null) ?? null,
    ]);
    setAvailable(listed !== null);
    if (listed) setDevices(listed);
    setThisComputer(local);
  }, [desktop]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function run(action: () => Promise<unknown>, failure: string) {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      await load();
      setPending(false);
    }
  }

  if (!available && !thisComputer && !devices.length) return null;
  return (
    <SettingsGroup title={<Trans>Computers</Trans>} data-testid="computer-devices">
      <SettingsRow
        label={<Trans>Team computers</Trans>}
        control={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setAdding(!adding);
              setDownloaded(false);
            }}
          >
            {adding ? <Trans>Cancel</Trans> : <Trans>Connect computer</Trans>}
          </Button>
        }
      />
      {adding && (
        <form
          className="grid gap-2 px-4 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || pending) return;
            void run(async () => {
              await downloadTeamEnrollment(name.trim(), platform);
              setAdding(false);
              setName("");
              setDownloaded(true);
            }, t`Could not connect computer`);
          }}
        >
          <label>
            <Trans>Computer name</Trans>{" "}
            <input
              required
              maxLength={128}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            <Trans>Operating system</Trans>{" "}
            <select
              value={platform}
              onChange={(event) =>
                setPlatform(event.target.value === "darwin" ? "darwin" : "linux")
              }
            >
              <option value="linux">Linux</option>
              <option value="darwin">macOS</option>
            </select>
          </label>
          <Button type="submit" disabled={pending || !name.trim()}>
            <Trans>Download pairing file</Trans>
          </Button>
        </form>
      )}
      {downloaded && (
        <p role="status" className="px-4 py-2">
          <Trans>
            On the chosen laptop, use the pairing file with the team worker. Keep this file private.
          </Trans>
        </p>
      )}
      {thisComputer ? (
        <SettingsRow
          label={
            <Label htmlFor={switchId} className="text-[14px] font-normal text-foreground">
              <Trans>Let bots use this computer</Trans>
            </Label>
          }
          control={
            <Switch
              id={switchId}
              data-testid="this-computer-toggle"
              checked={thisComputer.allowed}
              disabled={pending}
              onCheckedChange={(allowed) =>
                void run(() => desktop!.setAllowed(allowed), t`Could not change`)
              }
            />
          }
        />
      ) : null}
      {devices.map((device) => (
        <SettingsRow
          key={device.deviceId}
          label={
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="truncate">{device.name}</span>
              <span className="shrink-0 text-[12.5px] text-muted-foreground">
                {(device.runHost ? device.runnerOnline : device.connected) ? (
                  <Trans>Connected</Trans>
                ) : (
                  <Trans>Offline</Trans>
                )}
              </span>
            </p>
          }
          control={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t`Remove ${device.name}`}
              disabled={pending}
              className="text-destructive hover:text-destructive"
              onClick={() => void run(() => removeUserDevice(device.deviceId), t`Could not remove`)}
            >
              <Trash2 />
            </Button>
          }
        />
      ))}
      {error ? (
        <p role="alert" className="px-4 py-3 text-[12.5px] text-destructive">
          {error}
        </p>
      ) : null}
    </SettingsGroup>
  );
}
