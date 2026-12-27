#!/usr/bin/env node
// Settings used to be named after the product's old name. Renames those keys in .env to their
// SAYGORU_ names, once, keeping a copy of the file as it was. Values are never changed, and a
// key that already has a SAYGORU_ name is left alone. Run by start.mjs and install.sh.
//   node scripts/migrate-env.mjs [path/to/.env]
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LEGACY = /^(\s*(?:export\s+)?)OFFICE_([A-Za-z0-9_]+)(\s*=)/;

/** Returns the migrated text and how many keys were renamed. */
export function migrateEnvText(text) {
  const lines = text.split("\n");
  const defined = new Set(
    lines
      .map((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1])
      .filter(Boolean),
  );
  let renamed = 0;
  const out = lines.map((line) => {
    const match = LEGACY.exec(line);
    if (!match) return line;
    const key = `SAYGORU_${match[2]}`;
    if (defined.has(key)) return line;
    renamed += 1;
    return line.replace(LEGACY, `$1${key}$3`);
  });
  return { text: out.join("\n"), renamed };
}

export function migrateEnvFile(file) {
  if (!existsSync(file)) return 0;
  const before = readFileSync(file, "utf8");
  const { text, renamed } = migrateEnvText(before);
  if (renamed === 0) return 0;
  const mode = statSync(file).mode & 0o777;
  const backup = `${file}.before-rename`;
  if (!existsSync(backup)) writeFileSync(backup, before, { mode: 0o600 });
  const temp = `${file}.migrating`;
  writeFileSync(temp, text, { mode });
  chmodSync(temp, mode);
  renameSync(temp, file);
  return renamed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const file = path.resolve(process.argv[2] ?? path.join(root, ".env"));
  const renamed = migrateEnvFile(file);
  if (renamed > 0) {
    process.stdout.write(
      `Renamed ${renamed} settings in ${path.basename(file)} to their SAYGORU_ names (old copy: ${path.basename(file)}.before-rename)\n`,
    );
  }
}
