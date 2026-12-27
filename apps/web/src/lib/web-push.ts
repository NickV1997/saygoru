import { isStandalone } from "../pwa/standalone";
import { desktopBridge } from "./desktop";
import { rpc } from "./rpc";

/**
 * Web Push from the app's side: asking permission, subscribing this device, keeping the
 * server's copy fresh, and telling the server which chat is on screen so it doesn't buzz
 * for a reply you are already reading.
 */

const ON_KEY = "saygoru.push.on";

export type PushState =
  /** This browser has no Web Push at all. */
  | "unsupported"
  /** iPhone/iPad Safari tab: push only works from the Home Screen app. */
  | "needs-install"
  /** The server has no push keys. */
  | "unavailable"
  | "blocked"
  | "off"
  | "on";

function supported(): boolean {
  // The desktop app (Electron) exposes PushManager but has no push service behind it, so
  // subscribing always fails; it shows system notifications itself while it runs.
  return (
    typeof window !== "undefined" &&
    !desktopBridge() &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined"
  );
}

function isAppleMobile(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

function remember(on: boolean) {
  try {
    if (on) localStorage.setItem(ON_KEY, "1");
    else localStorage.removeItem(ON_KEY);
  } catch {
    // Private mode.
  }
}

/** This device gets agent news by push, so the open page shouldn't show its own copy. */
export function pushActiveHere(): boolean {
  try {
    return localStorage.getItem(ON_KEY) === "1" && Notification.permission === "granted";
  } catch {
    return false;
  }
}

/** The VAPID key as the bytes PushManager wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64url}${"=".repeat((4 - (base64url.length % 4)) % 4)}`
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!supported()) return null;
  // The worker registers on load in production builds; dev has none.
  const ready = navigator.serviceWorker.ready;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000));
  return Promise.race([ready, timeout]);
}

async function send(subscription: PushSubscription) {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth)
    throw new Error("The browser gave an incomplete subscription.");
  await rpc.push.subscribe({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    userAgent: navigator.userAgent.slice(0, 400),
  });
}

async function subscribeWith(publicKey: string): Promise<PushSubscription> {
  const reg = await registration();
  if (!reg) throw new Error("The app's background worker isn't running. Reload and try again.");
  const key = keyBytes(publicKey);
  let subscription = await reg.pushManager.getSubscription();
  if (subscription && !sameKey(subscription, key)) {
    await subscription.unsubscribe().catch(() => undefined);
    subscription = null;
  }
  subscription ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  await send(subscription);
  return subscription;
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const status = await rpc.push.status().catch(() => null);
  if (!status?.publicKey) return "unavailable";
  if (!pushActiveHere()) return "off";
  const reg = await registration();
  const subscription = await reg?.pushManager.getSubscription();
  return subscription ? "on" : "off";
}

/** Must run from a tap: iOS only shows the permission prompt for a user gesture. */
export async function enablePush(): Promise<PushState> {
  if (!supported()) return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  // Ask first, before any await, so the tap still counts as the gesture.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "blocked" : "off";
  const status = await rpc.push.status();
  if (!status.publicKey) return "unavailable";
  await subscribeWith(status.publicKey);
  remember(true);
  return "on";
}

export async function disablePush(): Promise<void> {
  remember(false);
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const subscription = await reg?.pushManager.getSubscription();
  if (!subscription) return;
  await Promise.allSettled([
    rpc.push.unsubscribe(
      { endpoint: subscription.endpoint },
      { signal: AbortSignal.timeout(3000) },
    ),
    subscription.unsubscribe(),
  ]);
}

/**
 * On launch: re-send this device's subscription (the push service may have rotated it, and
 * the server drops ones that failed), or re-make it if the browser lost it.
 */
export async function refreshPush(): Promise<void> {
  if (!supported() || Notification.permission !== "granted") return;
  if (!pushActiveHere()) return;
  const status = await rpc.push.status().catch(() => null);
  if (!status?.publicKey || !pushActiveHere()) return;
  await subscribeWith(status.publicKey);
}

let lastPresence = "";
/** Which chat is on screen; null when none or the app is hidden. */
export function reportPresence(threadKey: string | null, visible: boolean): void {
  if (!supported() || Notification.permission !== "granted") return;
  const signature = `${threadKey}|${visible}`;
  const now = Date.now();
  // Repeats are throttled; changes go at once.
  if (signature === lastPresence.split("@")[0] && now - Number(lastPresence.split("@")[1]) < 20_000)
    return;
  lastPresence = `${signature}@${now}`;
  void rpc.push.presence({ threadKey, visible }).catch(() => undefined);
}

/** Opening the app clears the icon badge; the next push sets it again. */
export function clearBadge(): void {
  const host = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  void host.clearAppBadge?.().catch(() => undefined);
}
