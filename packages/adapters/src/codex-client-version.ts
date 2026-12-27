/**
 * The ChatGPT models list only shows models the reporting Codex client can run, so a pinned
 * version hides every model released after it. Saygoru reports the newest published Codex
 * release instead, read from the public npm registry (no user data is sent), and never
 * anything older than the version it was built against.
 */
export const BUNDLED_CODEX_CLIENT_VERSION = "0.177.1";

const REGISTRY_URL = "https://registry.npmjs.org/@openai%2fcodex/latest";
const SUCCESS_TTL_MS = 24 * 60 * 60_000;
const FAILURE_TTL_MS = 60 * 60_000;
const TIMEOUT_MS = 3_000;
const MAX_BYTES = 64 * 1024;

type Version = [number, number, number];

export function parseStableVersion(value: unknown): Version | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function newer(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** The newer of a candidate and the bundled version; malformed candidates are ignored. */
export function atLeastBundled(candidate: unknown): string {
  const parsed = parseStableVersion(candidate);
  const bundled = parseStableVersion(BUNDLED_CODEX_CLIENT_VERSION)!;
  return parsed && newer(parsed, bundled) ? parsed.join(".") : BUNDLED_CODEX_CLIENT_VERSION;
}

export function createCodexClientVersionResolver(
  options: { fetch?: typeof fetch; now?: () => number; env?: NodeJS.ProcessEnv } = {},
): () => Promise<string> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const env = options.env ?? process.env;
  let cached: { version: string; expiresAt: number } | undefined;
  let inflight: Promise<string> | undefined;

  const lookUp = async (): Promise<string> => {
    try {
      const response = await fetchImpl(REGISTRY_URL, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = response.ok ? await response.text() : "";
      const version =
        text && text.length <= MAX_BYTES
          ? (JSON.parse(text) as { version?: unknown }).version
          : undefined;
      if (!parseStableVersion(version)) throw new Error("no version");
      const resolved = atLeastBundled(version);
      cached = { version: resolved, expiresAt: now() + SUCCESS_TTL_MS };
      return resolved;
    } catch {
      const fallback = cached?.version ?? BUNDLED_CODEX_CLIENT_VERSION;
      cached = { version: fallback, expiresAt: now() + FAILURE_TTL_MS };
      return fallback;
    }
  };

  return async () => {
    const override = env.SAYGORU_CODEX_CLIENT_VERSION?.trim();
    if (override) return parseStableVersion(override) ? override : BUNDLED_CODEX_CLIENT_VERSION;
    if (env.SAYGORU_LIVE_MODEL_CATALOG?.trim().toLowerCase() === "off") {
      return BUNDLED_CODEX_CLIENT_VERSION;
    }
    if (cached && cached.expiresAt > now()) return cached.version;
    inflight ??= lookUp().finally(() => {
      inflight = undefined;
    });
    return inflight;
  };
}

export const codexClientVersion = createCodexClientVersionResolver();
