-- Additive: the previous release never reads these constraints or this table.
CREATE UNIQUE INDEX "bots_id_spaceId_key" ON "bots"("id", "spaceId");

CREATE TABLE "bot_drafts" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "configSchemaVersion" TEXT NOT NULL,
  "config" JSONB NOT NULL,
  "configDigest" TEXT NOT NULL,
  "baseRevisionId" TEXT,
  "revisionCounter" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "compatibilityReport" JSONB NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "updatedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bot_drafts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bot_drafts_status_check" CHECK ("status" IN ('ACTIVE', 'CONFLICTED', 'ARCHIVED')),
  CONSTRAINT "bot_drafts_revisionCounter_check" CHECK ("revisionCounter" > 0),
  CONSTRAINT "bot_drafts_botId_spaceId_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "bot_drafts_botId_key" ON "bot_drafts"("botId");
CREATE UNIQUE INDEX "bot_drafts_botId_spaceId_key" ON "bot_drafts"("botId", "spaceId");
CREATE INDEX "bot_drafts_spaceId_status_idx" ON "bot_drafts"("spaceId", "status");

ALTER TABLE "bot_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY bot_drafts_tenant ON "bot_drafts"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY bot_drafts_system ON "bot_drafts"
  USING ((SELECT app_rls_bypass()));
