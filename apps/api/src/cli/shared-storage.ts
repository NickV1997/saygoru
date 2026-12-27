import { parseArgs } from "node:util";
import {
  contentKeyProviderFromEnv,
  createArtifactStore,
  LocalArtifactStore,
  migrateLocalArtifacts,
  unwrapEnvFromKeyManager,
} from "@saygoru/adapters";
import { loadRootEnv } from "@saygoru/core/node/load-root-env";
import { createDb } from "@saygoru/db";

loadRootEnv();
await unwrapEnvFromKeyManager();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "dry-run": { type: "boolean" } },
});
if (positionals.length !== 1 || positionals[0] !== "artifacts")
  throw new Error(
    "Usage: shared-storage artifacts [--dry-run] (see docs/self-host-storage.md#shared-storage-migration)",
  );
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const { prisma, pool, contentKeys } = createDb(process.env.DATABASE_URL, {
  applicationName: "saygoru-storage-migration",
  keyProvider: contentKeyProviderFromEnv(),
});
const dataDir = process.env.DATA_DIR ?? "./data";
try {
  const counts = await migrateLocalArtifacts(
    prisma,
    new LocalArtifactStore(dataDir, contentKeys),
    createArtifactStore(dataDir, prisma),
    { dryRun: values["dry-run"] },
  );
  // Counts only: never print object paths or account identifiers.
  process.stdout.write(`${JSON.stringify(counts)}\n`);
} finally {
  await prisma.$disconnect();
  await pool.end();
}
