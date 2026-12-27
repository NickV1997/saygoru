import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { MODEL_KEY_REJECTED_ERROR } from "@saygoru/contracts";
import { describe, expect, it, vi } from "vitest";
import { liveModelSibling } from "./pi-live-model.js";
import { probeCatalogProviderModels } from "./pi-models.js";
import { nativeCatalogProbeBaseUrl, probeNativeCatalogModels } from "./pi-native-catalog.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("native model lists", () => {
  it("pages through Anthropic's list with its own auth headers", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).includes("after_id=claude-b")
        ? json({ data: [{ id: "claude-c" }], has_more: false, last_id: "claude-c" })
        : json({
            data: [{ id: "claude-a" }, { id: "claude-b" }],
            has_more: true,
            last_id: "claude-b",
          }),
    );
    await expect(
      probeNativeCatalogModels({ provider: "anthropic", apiKey: " sk-ant-x " }, fetchImpl),
    ).resolves.toEqual(["claude-a", "claude-b", "claude-c"]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.anthropic.com/v1/models?limit=1000");
    expect(init?.headers).toMatchObject({
      "x-api-key": "sk-ant-x",
      "anthropic-version": "2023-06-01",
    });
    expect(init?.redirect).toBe("error");
  });

  it("keeps only Google models that answer chat requests", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).includes("pageToken=p2")
        ? json({
            models: [
              { name: "models/gemini-9-pro", supportedGenerationMethods: ["generateContent"] },
            ],
          })
        : json({
            models: [
              {
                name: "models/gemini-9-flash",
                supportedGenerationMethods: ["generateContent", "countTokens"],
              },
              { name: "models/text-embedding-9", supportedGenerationMethods: ["embedContent"] },
              { name: "models/veo-9", supportedGenerationMethods: ["predictLongRunning"] },
            ],
            nextPageToken: "p2",
          }),
    );
    await expect(
      probeNativeCatalogModels({ provider: "google", apiKey: "AIza-test" }, fetchImpl),
    ).resolves.toEqual(["gemini-9-flash", "gemini-9-pro"]);
    expect(fetchImpl.mock.calls[0]![1]?.headers).toMatchObject({ "x-goog-api-key": "AIza-test" });
  });

  it("reports a rejected key without echoing the key", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json({ error: "nope" }, 401));
    await expect(
      probeNativeCatalogModels({ provider: "anthropic", apiKey: "sk-ant-secret" }, fetchImpl),
    ).rejects.toThrow(MODEL_KEY_REJECTED_ERROR);
    const failing = vi.fn<typeof fetch>(async () => {
      throw new Error("connect failed for sk-ant-secret");
    });
    const error = await probeNativeCatalogModels(
      { provider: "anthropic", apiKey: "sk-ant-secret" },
      failing,
    ).catch((cause: Error) => cause);
    expect(String(error)).not.toContain("sk-ant-secret");
  });

  it("switches a provider's live list off if the registry moves it to another host", () => {
    expect(
      nativeCatalogProbeBaseUrl("anthropic", [
        { api: "anthropic-messages", baseUrl: "https://proxy.example.com" },
      ]),
    ).toBeNull();
    expect(
      nativeCatalogProbeBaseUrl("anthropic", [
        { api: "anthropic-messages", baseUrl: "https://api.anthropic.com/" },
      ]),
    ).toBe("https://api.anthropic.com/v1");
  });

  it("probes the catalog through the native list for Anthropic", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      json({ data: [{ id: "claude-opus-9" }], has_more: false }),
    );
    await expect(
      probeCatalogProviderModels({ provider: "anthropic", apiKey: "sk-ant-x" }, fetchImpl),
    ).resolves.toEqual(["claude-opus-9"]);
  });

  it("runs a newly listed model on the provider's own API and host", () => {
    const models = builtinModels();
    const anthropic = liveModelSibling(models, "anthropic", "claude-opus-9");
    expect(anthropic).toMatchObject({
      id: "claude-opus-9",
      api: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
    });
    const google = liveModelSibling(models, "google", "gemini-9-pro");
    expect(google).toMatchObject({ api: "google-generative-ai" });
    // OpenRouter serves two APIs on two hosts; its live models stay on the OpenAI one.
    expect(liveModelSibling(models, "openrouter", "vendor/new-model")?.api).toBe(
      "openai-completions",
    );
  });
});
