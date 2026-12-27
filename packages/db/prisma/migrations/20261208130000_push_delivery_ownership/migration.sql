BEGIN;
ALTER TABLE "events" ADD COLUMN "pushClaimed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "push_subscriptions"
  ADD COLUMN "sessionId" TEXT REFERENCES "session"("id") ON DELETE CASCADE,
  ADD COLUMN "visibleThread" TEXT,
  ADD COLUMN "visibleAt" TIMESTAMP(3);
CREATE INDEX "push_subscriptions_sessionId_idx" ON "push_subscriptions" ("sessionId");
COMMIT;
