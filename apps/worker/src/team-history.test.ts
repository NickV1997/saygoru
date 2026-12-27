import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "@saygoru/db";
import { describe, expect, it } from "vitest";
import { openTeamHistory } from "./team-history.js";

describe("laptop account history", () => {
  it("catches up across pages and refuses a fork, truncation or foreign account after reopening", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "team-ledger-"));
    const file = path.join(dir, "history.sqlite");
    let previous = "0".repeat(64);
    const rows = Array.from({ length: 270 }, (_, i) => {
      const seq = BigInt(i + 1);
      const body = JSON.stringify([
        1,
        "a",
        String(seq),
        "runs",
        "INSERT",
        "run",
        { status: "queued" },
      ]);
      const hash = createHash("sha256")
        .update(previous + body)
        .digest("hex");
      const row = { seq, body, previous, hash };
      previous = hash;
      return row;
    });
    const prisma = {
      teamHistory: {
        findMany: async ({ where }: { where: { seq: { gte: bigint } } }) =>
          rows.filter((r) => r.seq >= where.seq.gte).slice(0, 256),
      },
    } as unknown as PrismaClient;
    const signal = new AbortController().signal;
    try {
      const first = openTeamHistory(file, "a");
      try {
        await first.sync(prisma, signal);
      } finally {
        first.close();
      }
      expect(() => openTeamHistory(file, "b")).toThrow("integrity");
      const reopened = openTeamHistory(file, "a");
      try {
        const last = rows.at(-1)!;
        await reopened.sync(prisma, signal);
        last.hash = "f".repeat(64);
        await expect(reopened.sync(prisma, signal)).rejects.toThrow("diverged");
        rows.pop();
        await expect(reopened.sync(prisma, signal)).rejects.toThrow("diverged");
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
