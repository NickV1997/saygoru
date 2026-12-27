CREATE TABLE "resume_documents" (
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "connectionId" TEXT NOT NULL UNIQUE REFERENCES "connections"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "pdf" BYTEA NOT NULL,
  PRIMARY KEY ("spaceId", "userId")
);
ALTER TABLE "resume_documents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY resume_owner ON "resume_documents" USING (
  "userId" = current_setting('app.user_id', true) AND "spaceId" = current_setting('app.space_id', true)
);
CREATE POLICY resume_system ON "resume_documents" USING (app_rls_bypass());
