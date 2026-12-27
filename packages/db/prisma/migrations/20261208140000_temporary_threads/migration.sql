-- Temporary chats run as real agent threads that are deleted when the user closes them.
ALTER TABLE "threads" ADD COLUMN "temporaryBotId" TEXT;
CREATE INDEX "threads_temporaryBotId_idx" ON "threads"("temporaryBotId");
ALTER TABLE "threads" ADD CONSTRAINT "threads_temporaryBotId_fkey" FOREIGN KEY ("temporaryBotId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
