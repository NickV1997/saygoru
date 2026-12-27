import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { type Actor, attachmentMaxBytes } from "@saygoru/contracts";
import { AttachmentValidationError, decodeAttachmentBase64, hasPdfEnvelope } from "@saygoru/core";
import type { RouterContext } from "./context.js";

function ownerOf(actor: Actor) {
  return { spaceId: actor.spaceId, userId: actor.userId };
}

function connectionFor(actor: Actor) {
  const owner = ownerOf(actor);
  const id = `resume-${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}`;
  return {
    where: { id },
    update: { status: "connected" },
    create: {
      id,
      ...owner,
      connectorId: "resume",
      provider: "resume",
      displayName: "Resume Upload",
      status: "connected",
    },
  };
}

export function resumeRoutes({ authed, deps }: RouterContext) {
  const summary = { name: true, size: true } as const;
  return {
    resume: {
      connect: authed.resume.connect.handler(async ({ context }) => {
        await deps.prisma.connection.upsert(connectionFor(context.actor));
        return true;
      }),
      library: authed.resume.library.handler(async ({ context }) => {
        const connection = await deps.prisma.connection.findFirst({
          where: { ...ownerOf(context.actor), connectorId: "resume", status: "connected" },
          select: {
            resumes: {
              orderBy: [{ createdAt: "desc" }, { id: "asc" }],
              select: { id: true, ...summary },
            },
          },
        });
        return { connected: !!connection, documents: connection?.resumes ?? [] };
      }),
      download: authed.resume.download.handler(async ({ context, input }) => {
        const document = await deps.prisma.resumeDocument.findFirst({
          where: { ...ownerOf(context.actor), id: input.id },
          select: { name: true, pdf: true },
        });
        if (!document) throw new ORPCError("NOT_FOUND");
        return { name: document.name, contentBase64: Buffer.from(document.pdf).toString("base64") };
      }),
      deleteDocument: authed.resume.deleteDocument.handler(async ({ context, input }) => {
        const removed = await deps.prisma.resumeDocument.deleteMany({
          where: { ...ownerOf(context.actor), id: input.id },
        });
        return removed.count > 0;
      }),
      status: authed.resume.status.handler(({ context }) =>
        deps.prisma.resumeDocument.findFirst({
          where: ownerOf(context.actor),
          orderBy: { createdAt: "desc" },
          select: summary,
        }),
      ),
      upload: authed.resume.upload.handler(async ({ context, input }) => {
        let pdf: Uint8Array<ArrayBuffer>;
        try {
          pdf = Uint8Array.from(
            decodeAttachmentBase64(input.contentBase64, attachmentMaxBytes(deps.env)),
          );
        } catch (error) {
          if (error instanceof AttachmentValidationError)
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          throw error;
        }
        if (!hasPdfEnvelope(pdf)) {
          throw new ORPCError("BAD_REQUEST", { message: "Choose a complete PDF document." });
        }
        const name =
          input.name
            .split(/[\\/]/)
            .pop()
            ?.replace(/\p{Cc}/gu, "")
            .trim() || "Resume.pdf";
        const owner = ownerOf(context.actor);
        return deps.prisma.$transaction(async (tx) => {
          const connection = await tx.connection.upsert(connectionFor(context.actor));
          return tx.resumeDocument.create({
            data: { ...owner, connectionId: connection.id, name, size: pdf.byteLength, pdf },
            select: summary,
          });
        });
      }),
      remove: authed.resume.remove.handler(async ({ context }) => {
        await deps.prisma.connection.deleteMany({
          where: { ...ownerOf(context.actor), connectorId: "resume" },
        });
        return true;
      }),
    },
  };
}
