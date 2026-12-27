import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadVapidKeys, vapidSubject } from "./vapid.js";

describe("loadVapidKeys", () => {
  it("makes a key pair once, privately, and reuses it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vapid-"));
    const first = await loadVapidKeys({ dataDir, env: {}, origins: ["https://example.test"] });
    const second = await loadVapidKeys({ dataDir, env: {}, origins: [] });
    expect(second.publicKey).toBe(first.publicKey);
    expect(first.subject).toBe("https://example.test");
    expect((await stat(join(dataDir, "push-vapid.json"))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(join(dataDir, "push-vapid.json"), "utf8")).privateKey).toBe(
      first.privateKey,
    );
  });

  it("prefers keys from the environment", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vapid-"));
    const keys = await loadVapidKeys({
      dataDir,
      env: { VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" },
      origins: [],
    });
    expect(keys).toMatchObject({ publicKey: "pub", privateKey: "priv" });
  });
});

describe("vapidSubject", () => {
  it("never uses a plain http origin, which Apple rejects", () => {
    expect(vapidSubject(undefined, ["http://127.0.0.1:5173"])).toBe(
      "mailto:push@localhost.invalid",
    );
    expect(vapidSubject(undefined, ["http://127.0.0.1:5173", "https://a.test"])).toBe(
      "https://a.test",
    );
    expect(vapidSubject("mailto:ops@a.test", ["https://a.test"])).toBe("mailto:ops@a.test");
  });
});
