import { describe, expect, it, vi } from "vitest";
import {
  atLeastBundled,
  BUNDLED_CODEX_CLIENT_VERSION,
  createCodexClientVersionResolver,
} from "./codex-client-version.js";

const registry = (version: unknown) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ version })));

describe("Codex client version", () => {
  it("asks as the newest published Codex release and caches it for a day", async () => {
    let time = 0;
    const fetchImpl = registry("9.1.0");
    const resolve = createCodexClientVersionResolver({
      fetch: fetchImpl,
      now: () => time,
      env: {},
    });
    await expect(resolve()).resolves.toBe("9.1.0");
    time += 23 * 60 * 60_000;
    await expect(resolve()).resolves.toBe("9.1.0");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      "https://registry.npmjs.org/@openai%2fcodex/latest",
    );
  });

  it("never reports older than the bundled version, nor a malformed one", async () => {
    expect(atLeastBundled("0.1.0")).toBe(BUNDLED_CODEX_CLIENT_VERSION);
    expect(atLeastBundled("9.0.0-alpha.1")).toBe(BUNDLED_CODEX_CLIENT_VERSION);
    expect(atLeastBundled("../../x")).toBe(BUNDLED_CODEX_CLIENT_VERSION);
    expect(atLeastBundled("999.0.0")).toBe("999.0.0");
  });

  it("falls back to the bundled version when the registry cannot be read", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error("offline");
    });
    const resolve = createCodexClientVersionResolver({ fetch: fetchImpl, env: {} });
    await expect(resolve()).resolves.toBe(BUNDLED_CODEX_CLIENT_VERSION);
  });

  it("uses an operator override and skips the registry when live catalogs are off", async () => {
    const fetchImpl = registry("9.1.0");
    await expect(
      createCodexClientVersionResolver({
        fetch: fetchImpl,
        env: { SAYGORU_CODEX_CLIENT_VERSION: "1.2.3" },
      })(),
    ).resolves.toBe("1.2.3");
    await expect(
      createCodexClientVersionResolver({
        fetch: fetchImpl,
        env: { SAYGORU_LIVE_MODEL_CATALOG: "off" },
      })(),
    ).resolves.toBe(BUNDLED_CODEX_CLIENT_VERSION);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
