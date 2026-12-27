-- deferred
-- Office runs locally with no subscription, credits, referrals, access grants, signup survey or
-- push notifications. The previous release still wrote usage into the billing journal through
-- these triggers, so they go first, then the tables and their functions.
DROP TRIGGER IF EXISTS usage_audit_write ON usage_records;
DROP TRIGGER IF EXISTS usage_audit_revision ON usage_records;

DROP TABLE IF EXISTS "billing_audit_events";
DROP TABLE IF EXISTS "model_credit_lots";
DROP TABLE IF EXISTS "model_credit_entries";
DROP TABLE IF EXISTS "model_credit_accounts";
DROP TABLE IF EXISTS "billing_accounts";
DROP TABLE IF EXISTS "referrals";
DROP TABLE IF EXISTS "referral_codes";
DROP TABLE IF EXISTS "access_grants";
DROP TABLE IF EXISTS "signup_surveys";
DROP TABLE IF EXISTS "push_tokens";

DROP FUNCTION IF EXISTS billing_audit_account_closed();
DROP FUNCTION IF EXISTS billing_audit_credit();
DROP FUNCTION IF EXISTS billing_audit_immutable();
DROP FUNCTION IF EXISTS billing_audit_lot();
DROP FUNCTION IF EXISTS billing_audit_revision();
DROP FUNCTION IF EXISTS billing_audit_usage();
DROP FUNCTION IF EXISTS billing_credit_identity_immutable();

ALTER TABLE "deployment_settings" DROP COLUMN IF EXISTS "modelCreditsEnabled";
