ALTER TABLE "bots" ADD COLUMN "enabledSkillIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Skills used to reach every bot of their owner; keep that for the skills that exist now.
UPDATE "bots" AS b
SET "enabledSkillIds" = ARRAY(
  SELECT s."id" FROM "agent_skills" AS s WHERE s."userId" = b."userId" ORDER BY s."createdAt"
)
WHERE EXISTS (SELECT 1 FROM "agent_skills" AS s WHERE s."userId" = b."userId");
