-- V9 Task 9: which reviewed business evaluation suite grades a bot (additive).
-- The previous release never reads this table. Every row carries spaceId and binds the bot
-- to the same space.

CREATE TABLE "business_evaluation_profiles" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "suiteId" TEXT NOT NULL,
    "rubricVersion" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_evaluation_profiles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_evaluation_profiles_botId_suiteId_key" ON "business_evaluation_profiles"("botId", "suiteId");
CREATE INDEX "business_evaluation_profiles_spaceId_suiteId_idx" ON "business_evaluation_profiles"("spaceId", "suiteId");

ALTER TABLE "business_evaluation_profiles" ADD CONSTRAINT "business_evaluation_profiles_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_evaluation_profiles" ADD CONSTRAINT "business_evaluation_profiles_botId_spaceId_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "business_evaluation_profiles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_evaluation_profiles_tenant ON "business_evaluation_profiles"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY business_evaluation_profiles_system ON "business_evaluation_profiles"
  USING ((SELECT app_rls_bypass()));
