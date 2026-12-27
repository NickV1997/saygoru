import { t } from "@lingui/core/macro";
import type { UserDeviceList, UserDeviceSummary } from "@saygoru/contracts";
import { USER_DEVICE_PAIR_PATH, USER_DEVICE_PATH, userDeviceListSchema } from "@saygoru/contracts";
import { readBoundedJsonResponse } from "@saygoru/core";

export type UserComputers = {
  server?: UserDeviceList["server"];
  devices: UserDeviceSummary[];
};

/** The server's own computer and every computer the user has paired, for choosing where an agent runs. */
export async function listUserComputers(): Promise<UserComputers | null> {
  const devices: UserDeviceSummary[] = [];
  let server: UserComputers["server"];
  let after = "";
  do {
    const query = new URLSearchParams({ page: "1", ...(after ? { after } : {}) });
    const response = await fetch(`${USER_DEVICE_PATH}?${query}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(t`Could not load`);
    const page = userDeviceListSchema.parse(
      await readBoundedJsonResponse<unknown>(response, 1024 * 1024),
    );
    server ??= page.server;
    devices.push(...page.devices);
    if (page.next && page.next === after) throw new Error(t`Could not load`);
    after = page.next ?? "";
  } while (after);
  return { server, devices };
}

export async function listUserDevices(): Promise<UserDeviceSummary[] | null> {
  return (await listUserComputers())?.devices ?? null;
}

export async function removeUserDevice(deviceId: string): Promise<void> {
  const response = await fetch(`${USER_DEVICE_PATH}/${encodeURIComponent(deviceId)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(8_000),
  });
  await response.body?.cancel();
  if (!response.ok && response.status !== 404) throw new Error(t`Could not remove`);
}

export async function downloadTeamEnrollment(name: string, platform: "darwin" | "linux") {
  const response = await fetch(USER_DEVICE_PAIR_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, platform, runHost: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(t`Could not connect computer`);
  const { deviceId, token } = await response.json();
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ deviceId, token, serverUrl: window.location.origin })], {
      type: "application/json",
    }),
  );
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "saygoru-computer.json";
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
