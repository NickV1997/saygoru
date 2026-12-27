BEGIN;
ALTER TABLE "resume_documents"
  ADD COLUMN "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  DROP CONSTRAINT "resume_documents_pkey",
  DROP CONSTRAINT "resume_documents_connectionId_key";
ALTER TABLE "resume_documents" ADD PRIMARY KEY ("id");
ALTER TABLE "resume_documents" ALTER COLUMN "id" DROP DEFAULT;
CREATE INDEX "resume_documents_spaceId_userId_createdAt_idx" ON "resume_documents" ("spaceId","userId","createdAt");
COMMIT;
