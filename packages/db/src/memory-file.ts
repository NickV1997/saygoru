import { MEMORY_INDEX_PATH } from "@saygoru/contracts";
import type { Prisma, PrismaClient } from "./client.js";
import { withTransactionRetry } from "./transaction-retry.js";

type MemoryOwner = { spaceId: string; userId: string; botId: string | null; scope: "user" | "bot" };

function isOldProfileTemplate(doc: { scope: string; content: string }) {
  return (
    doc.scope === "user" &&
    (doc.content === "# Space memory\n\n" ||
      doc.content ===
        "# Space memory\n\nPreferences and context kept within this space live here.\n")
  );
}

/** Old backups and agents can contain multiple pages. Consolidate within one owner and scope,
 * retaining each prior revision and using the regular content-encryption client for all text. */
export async function readMemoryFile(prisma: PrismaClient, owner: MemoryOwner) {
  const docs = await prisma.memoryDocument.findMany({
    where: owner,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (docs.length === 1 && docs[0]!.path === MEMORY_INDEX_PATH && !isOldProfileTemplate(docs[0]!))
    return docs[0]!;
  return withTransactionRetry(() =>
    prisma.$transaction((tx) => mergeMemoryFiles(tx, owner), { isolationLevel: "Serializable" }),
  );
}

export async function mergeMemoryFiles(tx: Prisma.TransactionClient, owner: MemoryOwner) {
  const pages = await tx.memoryDocument.findMany({
    where: owner,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const main =
    pages.find((d) => d.path === MEMORY_INDEX_PATH) ??
    (await tx.memoryDocument.create({
      data: {
        ...owner,
        path: MEMORY_INDEX_PATH,
        content: owner.scope === "user" ? "# About me\n" : "# Memory\n",
      },
    }));
  const others = pages.filter((d) => d.id !== main.id);
  if (!others.length && !isOldProfileTemplate(main)) return main;
  let revision = main.revision;
  let content = main.content;
  // Some files were seeded before their first historical revision was recorded.
  if (
    !(await tx.memoryRevision.findFirst({
      where: { documentId: main.id, revision },
      select: { id: true },
    }))
  )
    await tx.memoryRevision.create({ data: { documentId: main.id, revision, content } });
  if (isOldProfileTemplate(main)) content = "# About me\n\n";
  for (const page of others) {
    const history = await tx.memoryRevision.findMany({
      where: { documentId: page.id },
      orderBy: { revision: "asc" },
      select: { id: true },
    });
    for (const entry of history) {
      await tx.memoryRevision.update({
        where: { id: entry.id },
        data: { documentId: main.id, revision: ++revision },
      });
    }
    const heading = page.path === "user/MEMORY.md" ? "Earlier notes" : page.path;
    content += `\n\n## ${heading}\n\n${page.content}`;
    await tx.memoryDocument.delete({ where: { id: page.id } });
  }
  await tx.memoryRevision.create({ data: { documentId: main.id, revision: ++revision, content } });
  return tx.memoryDocument.update({ where: { id: main.id }, data: { content, revision } });
}
