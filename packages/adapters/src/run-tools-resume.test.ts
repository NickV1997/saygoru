import { expect, it, vi } from "vitest";
import { fileTools } from "./run-tools-files.js";

it("retrieves the owner's current PDF into distinct working files and enforces the conversation boundary", async () => {
  const pdf = Buffer.from("%PDF-1.7\n\u0000\u0001\n%%EOF");
  const findFirst = vi.fn().mockResolvedValue({ name: "My CV.pdf", pdf });
  const writeFile = vi.fn();
  const ctx = {
    bot: { id: "agent", userId: "owner" },
    run: { spaceId: "space", userId: "owner", trigger: "user" },
    source: {},
    thread: { externalConversationId: "" },
    context: {},
    secrets: [],
    deps: { prisma: { resumeDocument: { findFirst } }, sandbox: { writeFile } },
    computer: {
      mode: "dedicated",
      get: async () => "computer",
      checkpoint: { markDirty: vi.fn() },
    },
  };
  const fetch = () =>
    fileTools.get_uploaded_resume!(
      ctx as never,
      {
        name: "get_uploaded_resume",
        args: { id: "original" },
        finish: async (result: unknown) => result,
      } as never,
    );
  const first = await fetch();
  expect(first).toEqual({
    path: expect.stringMatching(/^resumes\/[^/]+\/resume\.pdf$/),
    originalName: "My CV.pdf",
    mimeType: "application/pdf",
  });
  expect(findFirst.mock.calls[0]?.[0].where).toEqual({
    spaceId: "space",
    userId: "owner",
    id: "original",
  });
  expect(writeFile.mock.calls[0]?.[1]).toEqual({
    path: (first as { path: string }).path,
    content: pdf,
  });
  expect(await fetch()).not.toEqual(first);
  findFirst.mockResolvedValue(null);
  expect(await fetch()).toHaveProperty("error");
  ctx.thread.externalConversationId = "external";
  expect(await fetch()).toHaveProperty("error");
  ctx.thread.externalConversationId = "";
  ctx.run.userId = "different-owner";
  expect(await fetch()).toHaveProperty("error");
  expect(findFirst).toHaveBeenCalledTimes(3);
  expect(writeFile).toHaveBeenCalledTimes(2);
});

it("saves distinct tailored PDFs to a connected empty library and deduplicates a repeated tool call", async () => {
  const pdf = Buffer.from("%PDF-1.7\nQA\n%%EOF");
  const readFile = vi.fn().mockResolvedValue(pdf);
  const upsert = vi.fn(async ({ create }) => ({ id: create.id, name: create.name }));
  const connection = vi.fn().mockResolvedValue({ id: "library" });
  const ctx = {
    bot: { id: "agent", userId: "owner" },
    run: { id: "run", userId: "owner", spaceId: "space", trigger: "user" },
    source: {},
    thread: {},
    context: {},
    deps: {
      prisma: { connection: { findFirst: connection }, resumeDocument: { upsert } },
      sandbox: { readFile },
    },
    computer: { mode: "dedicated", get: async () => "computer", checkpoint: {} },
  };
  const save = (name: string, executionId: string) =>
    fileTools.save_resume!(
      ctx as never,
      {
        name: "save_resume",
        args: { path: "draft.pdf", name },
        executionId,
        finish: async (result: unknown) => result,
      } as never,
    );
  const first = await save("Accounting.pdf", "one");
  expect(await save("Accounting.pdf", "one")).toEqual(first);
  expect(await save("Payroll.pdf", "two")).not.toEqual(first);
  expect(upsert.mock.calls[0]?.[0]).toMatchObject({
    update: {},
    create: {
      name: "Accounting.pdf",
      spaceId: "space",
      userId: "owner",
      connectionId: "library",
      pdf: Uint8Array.from(pdf),
    },
  });
  readFile.mockResolvedValue(Buffer.from("not PDF"));
  expect(await save("Bad.pdf", "three")).toHaveProperty("error");
  connection.mockResolvedValue(null);
  expect(await save("Disconnected.pdf", "four")).toHaveProperty("error");
  expect(upsert).toHaveBeenCalledTimes(3);
});

it("reads the sole saved résumé as text without provisioning a computer and offers choices for multiple versions", async () => {
  const { readFile } = await import("node:fs/promises");
  const pdf = await readFile(new URL("./__fixtures__/resume-text.pdf", import.meta.url));
  const findMany = vi.fn().mockResolvedValue([{ id: "base", name: "Original.pdf" }]);
  const findFirst = vi.fn().mockResolvedValue({ name: "Original.pdf", pdf });
  const ctx = {
    bot: { userId: "owner" },
    run: { userId: "owner", spaceId: "space" },
    source: {},
    thread: {},
    deps: { prisma: { resumeDocument: { findMany, findFirst } } },
  };
  const read = (args: Record<string, unknown>) =>
    fileTools.get_uploaded_resume!(
      ctx as never,
      {
        args,
        finish: async (result: unknown) => result,
      } as never,
    );
  expect(await read({ read: true })).toMatchObject({
    id: "base",
    text: "Synthetic QA resume first",
    truncated: false,
  });
  const versions = [
    { id: "base", name: "Original.pdf" },
    { id: "tailored", name: "Analyst.pdf" },
  ];
  findMany.mockResolvedValue(versions);
  expect(await read({ read: true })).toEqual({ documents: versions });
  expect(findFirst).toHaveBeenCalledTimes(1);
  expect(await read({ read: true, id: "base" })).toHaveProperty("text");
});
