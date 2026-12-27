import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareHostDeviceRoot, readHostDeviceConfig } from "./host-device-config.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const example = {
  serverUrl: "http://127.0.0.1:5173",
  token: "a".repeat(64),
  root: "/tmp/example-host",
  enabled: true,
};
async function fixture(value: unknown = example) {
  const dir = await mkdtemp(path.join(tmpdir(), "saygoru-host-config-"));
  directories.push(dir);
  const file = path.join(dir, "config.json");
  await writeFile(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}
describe("host device configuration", () => {
  it("creates private driver state and refuses an existing shared directory", async () => {
    const file = await fixture();
    const root = path.join(path.dirname(file), "state");
    await prepareHostDeviceRoot(root);
    await chmod(root, 0o755);
    await expect(prepareHostDeviceRoot(root)).rejects.toThrow("private directory");
  });
  it("reads explicit consent and notices when the owner disables it", async () => {
    const file = await fixture();
    expect(await readHostDeviceConfig(file)).toEqual(example);
    await writeFile(file, JSON.stringify({ ...example, enabled: false }));
    expect((await readHostDeviceConfig(file)).enabled).toBe(false);
  });
  it("refuses credentials readable by other users", async () => {
    const file = await fixture();
    await chmod(file, 0o644);
    await expect(readHostDeviceConfig(file)).rejects.toThrow("readable only by its owner");
  });
  it("refuses symlinks", async () => {
    const file = await fixture();
    await symlink(file, `${file}.link`);
    await expect(readHostDeviceConfig(`${file}.link`)).rejects.toThrow();
  });
  it.each([
    { serverUrl: "http://example.test" },
    { serverUrl: "https://user:password@example.test" },
    { root: "relative" },
    { enabled: undefined },
    { token: "private-invalid-value" },
  ])("rejects invalid configuration without echoing secrets", async (change) => {
    const file = await fixture({ ...example, ...change });
    await expect(readHostDeviceConfig(file)).rejects.toThrow(
      "Host connection configuration must be valid and readable only by its owner.",
    );
  });
});
