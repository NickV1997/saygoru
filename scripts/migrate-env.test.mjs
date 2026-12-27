import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { migrateEnvFile, migrateEnvText } from "./migrate-env.mjs";

test("renames old-name keys, keeps values, comments and keys already renamed", () => {
  const { text, renamed } = migrateEnvText(
    [
      "# OFFICE_COMMENT=stays",
      "OFFICE_LOCAL_MODELS=a,b",
      "export OFFICE_HOST=example.com",
      "OFFICE_IMAGE_TAG=local",
      "SAYGORU_IMAGE_TAG=edge",
      "POSTGRES_USER=office",
      "",
    ].join("\n"),
  );
  assert.equal(renamed, 2);
  assert.equal(
    text,
    [
      "# OFFICE_COMMENT=stays",
      "SAYGORU_LOCAL_MODELS=a,b",
      "export SAYGORU_HOST=example.com",
      "OFFICE_IMAGE_TAG=local",
      "SAYGORU_IMAGE_TAG=edge",
      "POSTGRES_USER=office",
      "",
    ].join("\n"),
  );
});

test("rewrites the file once, keeps its permissions and a copy of the old one", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "saygoru-env-"));
  const file = path.join(dir, ".env");
  writeFileSync(file, "OFFICE_DESKTOP_STACK_TOKEN=abc\n", { mode: 0o600 });
  assert.equal(migrateEnvFile(file), 1);
  assert.equal(readFileSync(file, "utf8"), "SAYGORU_DESKTOP_STACK_TOKEN=abc\n");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(`${file}.before-rename`, "utf8"), "OFFICE_DESKTOP_STACK_TOKEN=abc\n");
  assert.equal(migrateEnvFile(file), 0);
});
