import { describe, expect, it, vi } from "vitest";
import {
  installPushHandlers,
  NAVIGATE_MESSAGE,
  type PushWorkerScope,
  readPushPayload,
} from "./push-worker";

function fakeScope(
  windows: { url: string; focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[] = [],
) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const scope = {
    location: { origin: "https://app.test" },
    registration: { showNotification: vi.fn(async () => undefined) },
    navigator: {
      setAppBadge: vi.fn(async () => undefined),
      clearAppBadge: vi.fn(async () => undefined),
    },
    clients: { matchAll: vi.fn(async () => windows), openWindow: vi.fn(async () => undefined) },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners[type] = listener;
    },
  };
  installPushHandlers(scope as unknown as PushWorkerScope);
  const fire = async (type: string, event: object) => {
    const waits: Promise<unknown>[] = [];
    listeners[type]?.({ ...event, waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);
  };
  return { scope, fire };
}

const data = (value: unknown) => ({ json: () => value, text: () => JSON.stringify(value) });

describe("push worker", () => {
  it("uses the message type the app listens for", async () => {
    const { PUSH_NAVIGATE_MESSAGE } = await import("../pages/shell/use-push-bridge");
    expect(NAVIGATE_MESSAGE).toBe(PUSH_NAVIGATE_MESSAGE);
  });

  it("shows the agent's notification and sets the icon badge", async () => {
    const { scope, fire } = fakeScope();
    await fire("push", {
      data: data({
        title: "Cyber Security",
        body: "Patched",
        tag: "thread:t1",
        url: "/app/b1",
        kind: "reply",
        badge: 3,
      }),
    });
    expect(scope.registration.showNotification).toHaveBeenCalledWith(
      "Cyber Security",
      expect.objectContaining({
        body: "Patched",
        tag: "thread:t1",
        renotify: true,
        data: { url: "/app/b1", kind: "reply" },
      }),
    );
    expect(scope.navigator.setAppBadge).toHaveBeenCalledWith(3);
  });

  it("always shows something, even for an unreadable push", async () => {
    const { scope, fire } = fakeScope();
    await fire("push", { data: null });
    expect(scope.registration.showNotification).toHaveBeenCalledTimes(1);
    expect(
      readPushPayload({ json: () => ({ title: "x", url: "https://evil.test" }), text: () => "" })
        .url,
    ).toBe("/app");
  });

  it("routes an open window to the chat, or opens one", async () => {
    const open = {
      url: "https://app.test/app",
      focus: vi.fn(async () => undefined),
      postMessage: vi.fn(),
    };
    const withWindow = fakeScope([open]);
    await withWindow.fire("notificationclick", {
      notification: { close: vi.fn(), data: { url: "/app/g/g1" } },
    });
    expect(open.postMessage).toHaveBeenCalledWith({ type: NAVIGATE_MESSAGE, url: "/app/g/g1" });
    expect(open.focus).toHaveBeenCalled();

    const closed = fakeScope();
    await closed.fire("notificationclick", {
      notification: { close: vi.fn(), data: { url: "/app/b1" } },
    });
    expect(closed.scope.clients.openWindow).toHaveBeenCalledWith("/app/b1");
  });
});
