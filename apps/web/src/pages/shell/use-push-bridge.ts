import { useEffect } from "react";
import { clearBadge, refreshPush, reportPresence } from "../../lib/web-push";

const HEARTBEAT_MS = 25_000;
/** Same as NAVIGATE_MESSAGE in pwa/push-worker; not imported, so the worker stays one file. */
export const PUSH_NAVIGATE_MESSAGE = "saygoru:navigate";

/**
 * Keeps this device's push subscription fresh, opens the chat a tapped notification points
 * at, and tells the server which chat is on screen so that chat doesn't buzz.
 */
export function usePushBridge(activeKey: string | null, navigate: (url: string) => void) {
  useEffect(() => {
    void refreshPush().catch(() => undefined);
    clearBadge();
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (
        data?.type === PUSH_NAVIGATE_MESSAGE &&
        typeof data.url === "string" &&
        data.url.startsWith("/")
      ) {
        navigate(data.url);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);

  useEffect(() => {
    const report = () => {
      const visible = document.visibilityState === "visible";
      reportPresence(activeKey, visible);
      if (visible) clearBadge();
    };
    report();
    document.addEventListener("visibilitychange", report);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") report();
    }, HEARTBEAT_MS);
    return () => {
      document.removeEventListener("visibilitychange", report);
      clearInterval(timer);
    };
  }, [activeKey]);
}
