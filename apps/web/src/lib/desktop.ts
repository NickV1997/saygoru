import type { SaygoruDesktop, SaygoruDesktopOAuthCallback } from "@saygoru/contracts";

export type { SaygoruDesktop, SaygoruDesktopOAuthCallback } from "@saygoru/contracts";

declare global {
  interface Window {
    saygoruDesktop?: SaygoruDesktop;
  }
}

export function desktopBridge(): SaygoruDesktop | undefined {
  return typeof window === "undefined" ? undefined : window.saygoruDesktop;
}

/** The compact `code#state` form the manual paste flow already accepts. */
/**
 * True when this page comes from a Saygoru on this computer. The desktop app runs its own local
 * instance on loopback; a remote server (a LAN or tailnet address) is never one it manages, so it
 * cannot hand that server this computer as a host.
 */
export function servedFromThisComputer(hostname = globalThis.location?.hostname ?? ""): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function desktopOAuthCode(callback: SaygoruDesktopOAuthCallback) {
  return callback.state === undefined ? callback.code : `${callback.code}#${callback.state}`;
}

/**
 * The authorize URL carries the attempt's PKCE state, so a captured code whose
 * state differs belongs to a different attempt — a popup left open by a
 * cancelled sign-in, say — and must not be spent on the current one.
 */
export function oauthStateOf(verificationUri: string): string | undefined {
  try {
    return new URL(verificationUri).searchParams.get("state") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Desktop sign-in redirects to a loopback URL the renderer never sees, so the main process
 * captures the code there and the copy-and-paste step can be skipped. No-ops in a browser.
 * Providers whose authorize URL carries no state cannot be correlated, so their codes are
 * always accepted.
 */
export function onDesktopOAuthCallback(
  listener: (code: string) => void,
  expectedState?: string,
): () => void {
  const oauth = desktopBridge()?.oauth;
  if (!oauth) return () => undefined;
  return oauth.onCallback((callback) => {
    if (expectedState !== undefined && callback.state !== expectedState) return;
    listener(desktopOAuthCode(callback));
  });
}

export function windowChromeKind(desktop?: SaygoruDesktop): "spacer" | "darwin" | "controls" {
  if (!desktop) return "spacer";
  if (desktop.platform === "darwin") return "darwin";
  if (desktop.nativeWindowFrame) return "spacer";
  return "controls";
}
