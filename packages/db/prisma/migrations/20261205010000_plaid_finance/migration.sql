CREATE TABLE "plaid_connections" (
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "recordId" TEXT NOT NULL,
  "ciphertext" TEXT NOT NULL,
  PRIMARY KEY ("spaceId", "userId")
);
ALTER TABLE "plaid_connections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY plaid_owner ON "plaid_connections" USING (
  "userId" = current_setting('app.user_id', true) AND "spaceId" = current_setting('app.space_id', true)
);
CREATE POLICY plaid_system ON "plaid_connections" USING (app_rls_bypass());
