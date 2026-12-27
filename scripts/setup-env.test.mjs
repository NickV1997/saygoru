import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";

test("fresh setup creates unique private credentials and preserves them on retry", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "saygoru setup "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(path.join(cwd, "scripts"));
  for (const name of [".env.example", "scripts/setup-env.mjs"]) {
    copyFileSync(new URL(`../${name}`, import.meta.url), path.join(cwd, name));
  }
  const setup = () => spawnSync(process.execPath, ["scripts/setup-env.mjs"], { cwd });
  assert.equal(setup().status, 0);
  const file = path.join(cwd, ".env");
  const settings = readFileSync(file, "utf8");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const env = parseEnv(settings);
  assert.equal(env.SIGNUPS_ENABLED, "first");
  assert.equal(env.SANDBOX_COMPUTER_EGRESS, "restricted");
  const keys = [
    env.POSTGRES_PASSWORD,
    env.POSTGRES_APP_PASSWORD,
    env.BETTER_AUTH_SECRET,
    env.ENCRYPTION_KEY,
    env.SCREEN_PROXY_SECRET,
    env.SANDBOX_SUPERVISOR_TOKEN,
  ];
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) assert.match(key, /^[a-f0-9]{48,64}$/);
  assert.equal(new URL(env.DATABASE_URL).password, env.POSTGRES_APP_PASSWORD);
  assert.equal(new URL(env.DATABASE_MIGRATION_URL).password, env.POSTGRES_PASSWORD);
  assert.notEqual(setup().status, 0);
  assert.equal(readFileSync(file, "utf8"), settings);
});
