import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { associatedPasskeyRpIds, PASSKEY_RP_ID, passkeyEntitlements } from "./passkeys.js";

// Builds name their passkey domain; set one before the module reads it.
vi.hoisted(() => {
  process.env.SAYGORU_PASSKEY_RP_ID = "saygoru.example.org";
});

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  build: { appId: string; mac: { entitlements: string; entitlementsInherit: string } };
};
const base = readFileSync(path.join(root, pkg.build.mac.entitlements), "utf8");

describe("associatedPasskeyRpIds", () => {
  const resourcesPath = "/Applications/Saygoru.app/Contents/Resources";
  const profile = "/Applications/Saygoru.app/Contents/embedded.provisionprofile";

  it("lists the hosted domain only for a packaged macOS app with an embedded profile", () => {
    const exists = (file: string) => file === profile;
    expect(
      associatedPasskeyRpIds({ platform: "darwin", packaged: true, resourcesPath, exists }),
    ).toEqual([PASSKEY_RP_ID]);
    expect(
      associatedPasskeyRpIds({
        platform: "darwin",
        packaged: true,
        resourcesPath,
        exists: () => false,
      }),
    ).toEqual([]);
    expect(
      associatedPasskeyRpIds({ platform: "darwin", packaged: false, resourcesPath, exists }),
    ).toEqual([]);
    expect(
      associatedPasskeyRpIds({ platform: "win32", packaged: true, resourcesPath, exists }),
    ).toEqual([]);
  });
});

describe("passkeyEntitlements", () => {
  it("adds the application identifier and webcredentials domain to the base entitlements", () => {
    const plist = passkeyEntitlements(base, "ABCDE12345", pkg.build.appId);
    expect(plist.startsWith(base.slice(0, base.lastIndexOf("</dict>")).trimEnd())).toBe(true);
    expect(plist).toContain(
      "<key>com.apple.application-identifier</key>\n    <string>ABCDE12345.dev.saygoru.desktop</string>",
    );
    expect(plist).toContain(
      `<key>com.apple.developer.associated-domains</key>\n    <array>\n      <string>webcredentials:${PASSKEY_RP_ID}</string>\n    </array>\n  </dict>\n</plist>`,
    );
  });

  it("marks a development build that fetches the association itself in developer mode", () => {
    const plist = passkeyEntitlements(base, "ABCDE12345", pkg.build.appId, { developerMode: true });
    expect(plist).toContain(`<string>webcredentials:${PASSKEY_RP_ID}?mode=developer</string>`);
    expect(plist).toContain("<key>com.apple.security.get-task-allow</key>\n    <true/>\n  </dict>");
    expect(passkeyEntitlements(base, "ABCDE12345", pkg.build.appId)).not.toContain(
      "get-task-allow",
    );
  });

  it("keeps helpers on the base entitlements", () => {
    expect(pkg.build.mac.entitlementsInherit).toBe(pkg.build.mac.entitlements);
    expect(base).not.toContain("associated-domains");
    expect(base).not.toContain("application-identifier");
  });

  it("rejects a malformed team or bundle identifier", () => {
    expect(() => passkeyEntitlements(base, "", pkg.build.appId)).toThrow();
    expect(() => passkeyEntitlements(base, "abcde12345", pkg.build.appId)).toThrow();
    expect(() => passkeyEntitlements(base, "ABCDE12345</string>", pkg.build.appId)).toThrow();
    expect(() => passkeyEntitlements(base, "ABCDE12345", "dev saygoru")).toThrow();
    const derived = passkeyEntitlements(base, "ABCDE12345", pkg.build.appId);
    expect(() => passkeyEntitlements(derived, "ABCDE12345", pkg.build.appId)).toThrow();
  });
});

describe("self-hosted passkey domain", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function load(rpId: string) {
    vi.stubEnv("SAYGORU_PASSKEY_RP_ID", rpId);
    vi.resetModules();
    return import("./passkeys.js");
  }

  it("has no relying party unless the build names one", async () => {
    const passkeys = await load("");
    expect(passkeys.PASSKEY_RP_ID).toBe("");
  });

  it("associates the build with SAYGORU_PASSKEY_RP_ID", async () => {
    const passkeys = await load(" Saygoru.Example.org ");
    expect(passkeys.PASSKEY_RP_ID).toBe("saygoru.example.org");
    expect(passkeys.passkeyEntitlements(base, "ABCDE12345", pkg.build.appId)).toContain(
      "<string>webcredentials:saygoru.example.org</string>",
    );
  });

  it.each(["https://saygoru.example.org", "localhost", "192.168.1.20", "saygoru.example.org:8443"])(
    "refuses to sign entitlements for %s",
    async (rpId) => {
      const passkeys = await load(rpId);
      expect(() => passkeys.passkeyEntitlements(base, "ABCDE12345", pkg.build.appId)).toThrow(
        "SAYGORU_PASSKEY_RP_ID",
      );
    },
  );
});
