import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { PrismaClient } from "@saygoru/db";

type Block = { seq: bigint; previous: string; body: string; hash: string };
export class TeamHistoryIntegrityError extends Error {}
const genesis = "0".repeat(64);

/** Each laptop retains its last verified account history even if the coordinator goes away. */
export function openTeamHistory(file: string, userId: string) {
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS blocks (seq INTEGER PRIMARY KEY, previous TEXT NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL)",
  );
  let seq = 0n;
  let hash = genesis;
  const insert = db.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?) ON CONFLICT(seq) DO NOTHING");
  const storedHash = db.prepare("SELECT hash FROM blocks WHERE seq = ?");
  const saved = db.prepare("SELECT * FROM blocks ORDER BY seq");
  saved.setReadBigInts(true);

  function verify(block: Block, priorSeq: bigint, previous: string) {
    const body = JSON.parse(block.body);
    if (
      block.seq !== priorSeq + 1n ||
      body[0] !== 1 ||
      body[1] !== userId ||
      String(body[2]) !== String(block.seq) ||
      block.previous !== previous ||
      createHash("sha256").update(previous).update(block.body).digest("hex") !== block.hash
    )
      throw new TeamHistoryIntegrityError("Team history integrity check failed.");
  }
  try {
    for (const row of saved.iterate()) {
      const block = row as Block;
      verify(block, seq, hash);
      seq = block.seq;
      hash = block.hash;
    }
  } catch (error) {
    db.close();
    throw error;
  }

  async function syncPages(read: (from: bigint) => Promise<Block[]>, signal: AbortSignal) {
    // Compare the overlapping block too: a restored or divergent server cannot silently
    // replace the user's last verified history, even when it has no more rows.
    for (;;) {
      signal.throwIfAborted();
      const page = await read(seq || 1n);
      const full = page.length === 256;
      if (seq && page.shift()?.hash !== hash)
        throw new TeamHistoryIntegrityError("Team history diverged from this laptop's saved copy.");
      if (!page.length) return;
      let nextSeq = seq;
      let nextHash = hash;
      db.exec("BEGIN");
      try {
        for (const block of page) {
          verify(block, nextSeq, nextHash);
          const { changes } = insert.run(block.seq, block.previous, block.body, block.hash);
          if (!changes && storedHash.get(block.seq)?.hash !== block.hash)
            throw new TeamHistoryIntegrityError("Conflicting local team history.");

          nextSeq = block.seq;
          nextHash = block.hash;
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      seq = nextSeq;
      hash = nextHash;
      if (!full) return;
    }
  }
  return {
    syncPages,
    sync(prisma: PrismaClient, signal: AbortSignal) {
      return syncPages(
        (from) =>
          prisma.teamHistory.findMany({
            where: { userId, seq: { gte: from } },
            orderBy: { seq: "asc" },
            take: 256,
          }),
        signal,
      );
    },
    close: () => db.close(),
  };
}
