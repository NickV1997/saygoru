/**
 * Web Push inside the service worker: shows what the server sent, even with the app closed
 * and the screen off, and opens the right chat on tap. Imported only by sw.ts so it is
 * bundled into the worker, never shared with the app.
 */

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  kind: string;
  badge?: number;
  requireInteraction?: boolean;
}

export const NAVIGATE_MESSAGE = "saygoru:navigate";

type ExtendableEvent = { waitUntil(promise: Promise<unknown>): void };
type PushEvent = ExtendableEvent & { data: { json(): unknown; text(): string } | null };
type NotificationClickEvent = ExtendableEvent & {
  notification: { close(): void; data?: unknown };
};
type WindowClient = {
  url: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
};

export type PushWorkerScope = {
  location: { origin: string };
  registration: {
    showNotification(title: string, options: Record<string, unknown>): Promise<void>;
  };
  navigator?: { setAppBadge?(count?: number): Promise<void>; clearAppBadge?(): Promise<void> };
  clients: {
    matchAll(options: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<readonly WindowClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(type: "push", listener: (event: PushEvent) => void): void;
  addEventListener(
    type: "notificationclick",
    listener: (event: NotificationClickEvent) => void,
  ): void;
};

const FALLBACK: PushPayload = {
  title: "Saygoru Agent",
  body: "One of your agents has something for you.",
  tag: "saygoru",
  url: "/app",
  kind: "reply",
};

export function readPushPayload(data: PushEvent["data"]): PushPayload {
  if (!data) return FALLBACK;
  try {
    const value = data.json() as Partial<PushPayload>;
    if (typeof value?.title !== "string") return FALLBACK;
    return {
      title: value.title,
      body: typeof value.body === "string" ? value.body : "",
      tag: typeof value.tag === "string" ? value.tag : FALLBACK.tag,
      url: typeof value.url === "string" && value.url.startsWith("/") ? value.url : "/app",
      kind: typeof value.kind === "string" ? value.kind : "reply",
      badge: typeof value.badge === "number" ? value.badge : undefined,
      requireInteraction: value.requireInteraction === true,
    };
  } catch {
    return { ...FALLBACK, body: data.text().slice(0, 180) || FALLBACK.body };
  }
}

export function installPushHandlers(scope: PushWorkerScope): void {
  scope.addEventListener("push", (event) => {
    const payload = readPushPayload(event.data);
    // iOS cancels a subscription whose pushes show nothing, so every push shows a notification.
    const shown = scope.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      // A new reply in the same chat replaces the old one but still buzzes.
      renotify: true,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      requireInteraction: payload.requireInteraction ?? false,
      silent: false,
      vibrate: payload.kind === "call" ? [400, 200, 400, 200, 400] : [200],
      timestamp: Date.now(),
      data: { url: payload.url, kind: payload.kind },
    });
    const badge =
      payload.badge === undefined
        ? Promise.resolve()
        : payload.badge > 0
          ? (scope.navigator?.setAppBadge?.(payload.badge) ?? Promise.resolve())
          : (scope.navigator?.clearAppBadge?.() ?? Promise.resolve());
    event.waitUntil(Promise.all([shown, badge.catch(() => undefined)]));
  });

  scope.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data as { url?: unknown } | undefined;
    const url = typeof data?.url === "string" && data.url.startsWith("/") ? data.url : "/app";
    event.waitUntil(
      scope.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then(async (windows) => {
          const open = windows.find((client) => client.url.startsWith(scope.location.origin));
          if (open) {
            // The app routes itself, so an open chat keeps its state instead of reloading.
            open.postMessage({ type: NAVIGATE_MESSAGE, url });
            await open.focus();
            return;
          }
          await scope.clients.openWindow(url);
        }),
    );
  });
}
