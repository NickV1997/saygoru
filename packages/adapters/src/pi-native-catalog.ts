import { MODEL_KEY_REJECTED_ERROR } from "@saygoru/contracts";

/**
 * Providers whose own API lists models somewhere other than an OpenAI-style `{base}/models`.
 * A provider qualifies only while every registry model of it speaks `api` at `registryBaseUrl`,
 * so a registry update that moves the provider elsewhere switches its live list off, not over.
 */
export const NATIVE_CATALOG_LISTS = {
  anthropic: {
    api: "anthropic-messages",
    registryBaseUrl: "https://api.anthropic.com",
    listBaseUrl: "https://api.anthropic.com/v1",
    format: "anthropic",
  },
  google: {
    api: "google-generative-ai",
    registryBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    listBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    format: "google",
  },
  // Mistral answers `GET /v1/models` in the OpenAI shape, so the OpenAI reader lists it.
  mistral: {
    api: "mistral-conversations",
    registryBaseUrl: "https://api.mistral.ai",
    listBaseUrl: "https://api.mistral.ai/v1",
    format: "openai",
  },
} as const;

export type NativeCatalogProvider = keyof typeof NATIVE_CATALOG_LISTS;

export function nativeCatalogList(provider: string) {
  return Object.hasOwn(NATIVE_CATALOG_LISTS, provider)
    ? NATIVE_CATALOG_LISTS[provider as NativeCatalogProvider]
    : undefined;
}

/** The provider's own models-list URL when its registry models all sit on the expected host. */
export function nativeCatalogProbeBaseUrl(
  provider: string,
  models: ReadonlyArray<{ api: string; baseUrl?: string }>,
): string | null {
  const list = nativeCatalogList(provider);
  if (!list || models.length === 0) return null;
  const pinned = models.every(
    (model) =>
      model.api === list.api && model.baseUrl?.replace(/\/+$/, "") === list.registryBaseUrl,
  );
  return pinned ? list.listBaseUrl : null;
}

const ANTHROPIC_VERSION = "2023-06-01";
const MAX_PAGES = 5;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_IDS = 2_000;
const MAX_ID_LENGTH = 256;
const PROBE_TIMEOUT_MS = 5_000;

type Page = { ids: string[]; next?: string };

/** Lists the chat models an Anthropic or Google API key can use, following pagination. */
export async function probeNativeCatalogModels(
  input: { provider: string; apiKey: string },
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<string[]> {
  const list = nativeCatalogList(input.provider);
  if (!list || list.format === "openai")
    throw new Error("This provider has no native models list.");
  const apiKey = input.apiKey.trim();
  const merged = AbortSignal.any([
    AbortSignal.timeout(PROBE_TIMEOUT_MS),
    ...(signal ? [signal] : []),
  ]);
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result =
      list.format === "anthropic"
        ? await anthropicPage(list.listBaseUrl, apiKey, cursor, fetchImpl, merged, signal)
        : await googlePage(list.listBaseUrl, apiKey, cursor, fetchImpl, merged, signal);
    for (const id of result.ids) {
      if (id.length > MAX_ID_LENGTH || ids.length >= MAX_IDS) {
        throw new Error("Model server returned too many or overly long model ids");
      }
      if (!ids.includes(id)) ids.push(id);
    }
    if (!result.next) return ids;
    cursor = result.next;
  }
  return ids;
}

async function anthropicPage(
  base: string,
  apiKey: string,
  after: string | undefined,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  callerSignal: AbortSignal | undefined,
): Promise<Page> {
  const url = new URL(`${base}/models`);
  url.searchParams.set("limit", "1000");
  if (after) url.searchParams.set("after_id", after);
  const body = (await readList(
    url,
    { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
    fetchImpl,
    signal,
    callerSignal,
  )) as { data?: unknown; has_more?: unknown; last_id?: unknown };
  if (!Array.isArray(body.data))
    throw new Error("Model server response did not include a models list.");
  const ids = body.data.flatMap((entry) =>
    typeof entry?.id === "string" && entry.id.trim() ? [entry.id.trim()] : [],
  );
  const next =
    body.has_more === true && typeof body.last_id === "string" && body.last_id
      ? body.last_id
      : undefined;
  return { ids, next };
}

async function googlePage(
  base: string,
  apiKey: string,
  pageToken: string | undefined,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  callerSignal: AbortSignal | undefined,
): Promise<Page> {
  const url = new URL(`${base}/models`);
  url.searchParams.set("pageSize", "1000");
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const body = (await readList(
    url,
    { "x-goog-api-key": apiKey },
    fetchImpl,
    signal,
    callerSignal,
  )) as { models?: unknown; nextPageToken?: unknown };
  if (!Array.isArray(body.models)) {
    throw new Error("Model server response did not include a models list.");
  }
  // Only models that answer chat requests; embeddings, Imagen and Veo use other methods.
  const ids = body.models.flatMap((entry) => {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    const methods = Array.isArray(entry?.supportedGenerationMethods)
      ? entry.supportedGenerationMethods
      : [];
    if (!name.startsWith("models/") || !methods.includes("generateContent")) return [];
    const id = name.slice("models/".length);
    return id ? [id] : [];
  });
  const next =
    typeof body.nextPageToken === "string" && body.nextPageToken ? body.nextPageToken : undefined;
  return { ids, next };
}

async function readList(
  url: URL,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  callerSignal: AbortSignal | undefined,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url.href, {
      headers: { Accept: "application/json", ...headers },
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (callerSignal?.aborted) throw error;
    // Transport errors may carry the request's credential. Never forward them.
    throw new Error("Could not list models. Try again.");
  }
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(MODEL_KEY_REJECTED_ERROR);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`Model server returned ${response.status}.`);
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("Model server response is too large.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Model server returned an empty response.");
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Model server response is too large.");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Model server returned invalid JSON.");
  }
}
