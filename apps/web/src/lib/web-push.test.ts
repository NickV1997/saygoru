// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { rpc } from "./rpc";
import { disablePush, refreshPush } from "./web-push";

vi.mock("./rpc", () => ({
  rpc: { push: { unsubscribe: vi.fn(), status: vi.fn() } },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("revokes the local subscription even when the server is unreachable and stays off on refresh", async () => {
  const subscription = {
    endpoint: "https://push.test/device",
    unsubscribe: vi.fn(async () => true),
  };
  const registration = { pushManager: { getSubscription: async () => subscription } };
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration } });
  vi.mocked(rpc.push.unsubscribe).mockRejectedValue(new Error("offline"));
  localStorage.setItem("saygoru.push.on", "1");

  await disablePush();
  expect(rpc.push.unsubscribe).toHaveBeenCalledWith(
    { endpoint: subscription.endpoint },
    expect.anything(),
  );
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(localStorage.getItem("saygoru.push.on")).toBeNull();
  await refreshPush();
  expect(rpc.push.status).not.toHaveBeenCalled();
});
