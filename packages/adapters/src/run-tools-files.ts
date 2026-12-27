import { createHash, randomUUID } from "node:crypto";
import { ATTACHMENT_MAX_BYTES } from "@saygoru/contracts";
import {
  attachmentExtensionForMimeType,
  hasPdfEnvelope,
  inferAttachmentMimeType,
  isBackgroundRunTrigger,
} from "@saygoru/core";
import { resolveBotWorkspacePath } from "./computer-support.js";
import { desktopProtectionGuardMessage } from "./desktop-command-guard.js";
import { protectedActivateScriptWriteRefusal } from "./desktop-guard-words.js";
import { generateMediaFromTool } from "./media-generation-tools.js";
import type { RunContext } from "./run-context.js";
import { persistMessageInTransaction, publishMessage } from "./run-messages.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { recordComputerAction } from "./run-tools-computer.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";
import { textContentArg } from "./tool-text.js";
import { fetchSafeWebBytes } from "./web-ssrf.js";
import type { RunWorkspace } from "./workspace-file-tools.js";
import { listFilesFromTool, readFileFromTool, renderPlotFromTool } from "./workspace-file-tools.js";

function runWorkspace(ctx: RunContext, call: ToolCall): RunWorkspace {
  return {
    botId: ctx.bot.id,
    computerMode: ctx.computer.mode,
    projectRoot: ctx.computer.projectRoot,
    computer: () => ctx.computer.get("tool", call.name),
    markDirty: () => ctx.computer.checkpoint.markDirty(),
    context: ctx.context,
    runSecrets: ctx.secrets,
  };
}

/** Generate an image or video, or with recoverOnly, only resume a job an earlier attempt started. */
export async function callMediaTool(ctx: RunContext, call: ToolCall, recoverOnly = false) {
  const { deps, run, bot, thread, context } = ctx;
  const { name, args, executionId, applied } = call;
  const mediaGeneration = ctx.providers.mediaGeneration;
  if (
    (name !== "generate_image" && name !== "generate_video") ||
    isBackgroundRunTrigger(run.trigger) ||
    !mediaGeneration ||
    !deps.artifacts
  )
    return { error: "Media generation is unavailable." };
  const artifacts = deps.artifacts;
  return generateMediaFromTool({
    name,
    args,
    executionId: applied?.effect.id ?? executionId,
    recoverOnly,
    provider: mediaGeneration,
    prisma: deps.prisma,
    context,
    run,
    attach: (output, fileName, job) =>
      attachWorkspaceFileToThread(
        { prisma: deps.prisma, artifacts, maxUploadSizeBytes: deps.maxUploadSizeBytes },
        {
          spaceId: run.spaceId,
          userId: run.userId,
          botId: bot.id,
          groupId: thread.groupId ?? undefined,
          runId: run.id,
          filePath: fileName,
          bytes: output.bytes,
          operationId: executionId,
          onAttached: async (tx, artifact) => {
            const checkpointed = await tx.externalEffect.updateMany({
              where: {
                id: job.id,
                status: { not: "media_completed" },
                result: { equals: job.result },
              },
              data: {
                status: "media_polling",
                result: { ...job.result, artifactId: artifact.id },
              },
            });
            if (!checkpointed.count) throw new Error("Media attachment was already checkpointed");
          },
        },
      ),
    publish: async (block, jobId, artifactId) => {
      const committed = await deps.prisma.$transaction(async (tx) => {
        // Commit completion with the message so a restarted poll cannot post twice.
        const claimed = await tx.externalEffect.updateMany({
          where: { id: jobId, status: { not: "media_completed" } },
          data: {
            status: "media_completed",
            result: { provider: mediaGeneration.id, artifactId },
          },
        });
        if (!claimed.count) return null;
        return persistMessageInTransaction(tx, run, "bot", [block]);
      });
      if (committed)
        await deps.events
          .notify(run.threadId, committed.eventSeq, committed.firstResponseRunId)
          .catch(() => undefined);
    },
  });
}

async function generateMedia(ctx: RunContext, call: ToolCall) {
  return call.finish(await callMediaTool(ctx, call));
}

function resumeOwner(ctx: RunContext) {
  if (
    ctx.bot.userId !== ctx.run.userId ||
    ctx.source.messagingChannelRun ||
    ctx.thread.externalConversationId ||
    ctx.source.peerMessage ||
    ctx.bot.wizard ||
    ctx.run.trigger === "webhook"
  )
    return null;
  return { spaceId: ctx.run.spaceId, userId: ctx.run.userId };
}

async function retrieveResume(
  ctx: RunContext,
  call: ToolCall,
  owner: { spaceId: string; userId: string },
  id: string,
) {
  const document = await ctx.deps.prisma.resumeDocument.findFirst({
    where: { ...owner, id },
    select: { name: true, pdf: true },
  });
  if (!document) return call.finish({ error: "That résumé is no longer in your library." });
  if (call.args.read === true) {
    const { readResumeText } = await import("./resume-text.js");
    return call.finish({
      id,
      originalName: document.name,
      ...(await readResumeText(document.pdf)),
    });
  }
  const workspace = runWorkspace(ctx, call);
  const path = `resumes/${randomUUID()}/resume.pdf`;
  workspace.markDirty();
  await ctx.deps.sandbox.writeFile(
    await workspace.computer(),
    {
      path: resolveBotWorkspacePath(
        workspace.computerMode,
        workspace.botId,
        path,
        workspace.projectRoot,
      ),
      content: document.pdf,
    },
    workspace.context,
  );
  return call.finish({ path, originalName: document.name, mimeType: "application/pdf" });
}

/** Workspace files, attachments, plots and generated media. */
export const fileTools: ToolHandlers = {
  async get_uploaded_resume(ctx, call) {
    const owner = resumeOwner(ctx);
    if (!owner) return call.finish({ error: "Resume unavailable in this conversation." });
    const id = call.args?.id;
    if (!id || call.args?.list) {
      const documents = await ctx.deps.prisma.resumeDocument.findMany({
        where: owner,
        select: { id: true, name: true },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      });
      if (call.args?.list || documents.length !== 1) return call.finish({ documents });
      return retrieveResume(ctx, call, owner, documents[0]!.id);
    }
    return retrieveResume(ctx, call, owner, String(id));
  },
  async save_resume(ctx, call) {
    const owner = resumeOwner(ctx);
    if (!owner) return call.finish({ error: "Resume unavailable in this conversation." });
    const connection = await ctx.deps.prisma.connection.findFirst({
      where: { ...owner, connectorId: "resume", status: "connected" },
      select: { id: true },
    });
    if (!connection) return call.finish({ error: "Connect Resume Upload first." });
    const name = String(call.args.name ?? "").trim();
    const path = String(call.args.path ?? "").trim();
    if (
      !path ||
      !name.toLowerCase().endsWith(".pdf") ||
      name.length > 255 ||
      /[\\/\p{Cc}]/u.test(name)
    )
      return call.finish({ error: "Provide a workspace path and a descriptive PDF filename." });
    const workspace = runWorkspace(ctx, call);
    const source = resolveBotWorkspacePath(
      workspace.computerMode,
      workspace.botId,
      path,
      workspace.projectRoot,
    );
    const bytes = await ctx.deps.sandbox.readFile(
      await workspace.computer(),
      source,
      workspace.context,
    );
    if (
      bytes.byteLength > (ctx.deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES) ||
      !hasPdfEnvelope(bytes)
    )
      return call.finish({ error: "Choose a complete PDF within the upload size limit." });
    const id = createHash("sha256")
      .update(JSON.stringify([connection.id, ctx.run.id, call.executionId]))
      .digest("hex");
    const document = await ctx.deps.prisma.resumeDocument.upsert({
      where: { id },
      update: {},
      create: {
        id,
        ...owner,
        connectionId: connection.id,
        name,
        pdf: Uint8Array.from(bytes),
        size: bytes.byteLength,
      },
      select: { id: true, name: true },
    });
    return call.finish({ saved: true, ...document });
  },
  async list_files(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    const workspace = runWorkspace(ctx, call);
    return listFilesFromTool(deps.sandbox, workspace, args);
  },
  async read_file(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    const workspace = runWorkspace(ctx, call);
    return readFileFromTool(deps.sandbox, workspace, args);
  },
  async write_file(ctx, call) {
    const { deps, bot, context } = ctx;
    const { name, args } = call;
    const filePath = String(args.path ?? "notes/result.txt");
    if (ctx.computer.graphical) {
      const activateRefusal = protectedActivateScriptWriteRefusal(filePath);
      if (activateRefusal) {
        return call.finish({ error: desktopProtectionGuardMessage(activateRefusal) });
      }
    }
    const content = new TextEncoder().encode(textContentArg(args.content, ""));
    ctx.computer.checkpoint.markDirty();
    try {
      await deps.sandbox.writeFile(
        await ctx.computer.get("tool", name),
        {
          path: resolveBotWorkspacePath(
            ctx.computer.mode,
            bot.id,
            filePath,
            ctx.computer.projectRoot,
          ),
          content,
        },
        context,
      );
    } catch (error) {
      await recordComputerAction(ctx, call, "write_file", filePath, {
        error: error instanceof Error ? error.message : "could not write file",
      });
      throw error;
    }
    await recordComputerAction(ctx, call, "write_file", filePath, { bytes: content.byteLength });
    return call.finish({ ok: true, path: filePath });
  },
  generate_image: generateMedia,
  generate_video: generateMedia,
  async render_plot(ctx, call) {
    const { deps, run } = ctx;
    const { args, executionId } = call;
    const workspace = runWorkspace(ctx, call);
    return renderPlotFromTool(deps, run, args, executionId, workspace, call.finish);
  },
  async attach_file(ctx, call) {
    const { deps, run, bot, thread, context } = ctx;
    const { name, args, executionId } = call;
    if (typeof args.url === "string" && args.url.trim() && !args.path) {
      return attachUrlToThread(ctx, call, args.url.trim());
    }
    const filePath = String(args.path ?? "");
    const failAttach = async (error: string) => {
      await recordComputerAction(ctx, call, "attach_file", filePath, { error });
      return call.finish({ error, path: filePath });
    };
    if (!deps.artifacts) return failAttach("artifact storage unavailable");
    const storedPath = resolveBotWorkspacePath(
      ctx.computer.mode,
      bot.id,
      filePath,
      ctx.computer.projectRoot,
    );
    let bytes: Uint8Array;
    try {
      bytes = await deps.sandbox.readFile(
        await ctx.computer.get("tool", name),
        storedPath,
        context,
        {
          maxBytes: deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES,
        },
      );
    } catch {
      return failAttach("file not found or unreadable");
    }
    const mimeType = inferAttachmentMimeType(filePath);
    if (!mimeType) return failAttach("unsupported attachment type");
    try {
      const attached = await attachWorkspaceFileToThread(
        {
          prisma: deps.prisma,
          artifacts: deps.artifacts,
          maxUploadSizeBytes: deps.maxUploadSizeBytes,
        },
        {
          spaceId: run.spaceId,
          userId: run.userId,
          botId: bot.id,
          groupId: thread.groupId ?? undefined,
          runId: run.id,
          filePath,
          bytes,
          operationId: executionId,
          name: typeof args.name === "string" ? args.name : undefined,
          description: typeof args.description === "string" ? args.description : undefined,
        },
      );
      await publishMessage(deps, run, "bot", [attached.block]);
      await recordComputerAction(ctx, call, "attach_file", filePath);
      return call.finish({ ok: true, artifactId: attached.artifactId, path: filePath });
    } catch (error) {
      return failAttach(error instanceof Error ? error.message : "could not attach file");
    }
  },
};

const MEDIA_DOWNLOAD_TIMEOUT_MS = 120_000;

/** The file name a downloaded link is saved under: its last path segment, made safe, with
 * the extension its type calls for. */
function downloadedFileName(href: string, mimeType: string): string {
  let segment = "";
  try {
    segment = decodeURIComponent(new URL(href).pathname.split("/").pop() ?? "");
  } catch {
    segment = "";
  }
  const stem = segment
    .replace(/\.[^.]*$/, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return `${stem || "media"}${attachmentExtensionForMimeType(mimeType)}`;
}

/** Downloads a file another tool made, such as a generated image or video it returned as a
 * link, and shows it in the chat. Public addresses only; the upload size limit applies. */
async function attachUrlToThread(ctx: RunContext, call: ToolCall, url: string) {
  const { deps, run, bot, thread, context } = ctx;
  const { args, executionId } = call;
  const fail = (error: string) => call.finish({ error, url });
  if (!deps.artifacts) return fail("artifact storage unavailable");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail("url is not a valid web address");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return fail("url must start with https:// or http://");
  }
  const limit = deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;
  let response: Awaited<ReturnType<typeof fetchSafeWebBytes>>;
  try {
    response = await fetchSafeWebBytes(parsed.href, {
      maxBytes: limit,
      timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
      signal: context.signal,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "download failed";
    return fail(
      /too large/i.test(reason)
        ? `the file is larger than the ${Math.round(limit / 1024 / 1024)} MB attachment limit (MAX_UPLOAD_SIZE_MB); give the user the link instead`
        : `could not download url: ${reason}`,
    );
  }
  const reported = response.contentType?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
  const urlName = (() => {
    try {
      return decodeURIComponent(new URL(response.url).pathname.split("/").pop() ?? "");
    } catch {
      return "";
    }
  })();
  const mimeType = inferAttachmentMimeType(urlName, reported);
  if (!mimeType) {
    return fail(
      `url is not an image, video or other supported file (${reported ?? "unknown type"})`,
    );
  }
  try {
    const attached = await attachWorkspaceFileToThread(
      {
        prisma: deps.prisma,
        artifacts: deps.artifacts,
        maxUploadSizeBytes: deps.maxUploadSizeBytes,
      },
      {
        spaceId: run.spaceId,
        userId: run.userId,
        botId: bot.id,
        groupId: thread.groupId ?? undefined,
        runId: run.id,
        filePath: downloadedFileName(response.url, mimeType),
        bytes: response.body,
        operationId: executionId,
        name: typeof args.name === "string" ? args.name : undefined,
        description: typeof args.description === "string" ? args.description : undefined,
      },
    );
    await publishMessage(deps, run, "bot", [attached.block]);
    return call.finish({ ok: true, artifactId: attached.artifactId, url });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "could not attach file");
  }
}
