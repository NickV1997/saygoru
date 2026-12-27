-- The setup Wizard is a per-member bot hidden from rosters.
ALTER TABLE "bots" ADD COLUMN "wizard" BOOLEAN NOT NULL DEFAULT false;
