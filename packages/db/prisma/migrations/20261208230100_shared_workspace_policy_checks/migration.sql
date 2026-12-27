-- Use the normal once-per-statement system context check on these account-owned records.
ALTER POLICY plaid_system ON plaid_connections USING ((SELECT app_rls_bypass()));
ALTER POLICY resume_system ON resume_documents USING ((SELECT app_rls_bypass()));
