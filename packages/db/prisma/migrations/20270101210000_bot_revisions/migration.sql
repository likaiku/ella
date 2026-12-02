-- Additive: the previous release never reads these columns, constraints, tables, or trigger.
ALTER TABLE "bots"
  ADD COLUMN "publishedAt" TIMESTAMP(3),
  ADD COLUMN "publishedRevisionId" TEXT;

CREATE TABLE "bot_revisions" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "revisionNumber" INTEGER NOT NULL,
  "configSchemaVersion" TEXT NOT NULL,
  "config" JSONB NOT NULL,
  "configDigest" TEXT NOT NULL,
  "dependencyDigest" TEXT,
  "displaySnapshot" JSONB,
  "changeSummary" TEXT,
  "sourceDraftId" TEXT,
  "compatibilityReport" JSONB NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
  CONSTRAINT "bot_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bot_revisions_status_check" CHECK ("status" IN ('PUBLISHED', 'RETIRED')),
  CONSTRAINT "bot_revisions_revisionNumber_check" CHECK ("revisionNumber" > 0)
);

CREATE TABLE "bot_revision_operations" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bot_revision_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bot_revision_operations_action_check" CHECK ("action" IN ('PUBLISH', 'ROLLBACK'))
);

CREATE INDEX "bot_revisions_spaceId_createdAt_idx" ON "bot_revisions"("spaceId", "createdAt");
CREATE UNIQUE INDEX "bot_revisions_botId_revisionNumber_key" ON "bot_revisions"("botId", "revisionNumber");
CREATE UNIQUE INDEX "bot_revisions_id_botId_spaceId_key" ON "bot_revisions"("id", "botId", "spaceId");
CREATE INDEX "bot_revision_operations_spaceId_createdAt_idx" ON "bot_revision_operations"("spaceId", "createdAt");
CREATE UNIQUE INDEX "bot_revision_operations_idempotency_key" ON "bot_revision_operations"("spaceId", "botId", "actorUserId", "action", "idempotencyKey");
CREATE INDEX "bots_publishedRevisionId_idx" ON "bots"("publishedRevisionId");
CREATE UNIQUE INDEX "bots_publishedRevisionId_id_spaceId_key" ON "bots"("publishedRevisionId", "id", "spaceId");

ALTER TABLE "bots"
  ADD CONSTRAINT "bots_publishedRevisionId_id_spaceId_fkey"
  FOREIGN KEY ("publishedRevisionId", "id", "spaceId")
  REFERENCES "bot_revisions"("id", "botId", "spaceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bot_drafts"
  ADD CONSTRAINT "bot_drafts_baseRevisionId_botId_spaceId_fkey"
  FOREIGN KEY ("baseRevisionId", "botId", "spaceId")
  REFERENCES "bot_revisions"("id", "botId", "spaceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bot_revisions"
  ADD CONSTRAINT "bot_revisions_botId_spaceId_fkey"
  FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bot_revision_operations"
  ADD CONSTRAINT "bot_revision_operations_botId_spaceId_fkey"
  FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION bot_revisions_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF (
    NEW."id", NEW."spaceId", NEW."botId", NEW."revisionNumber",
    NEW."configSchemaVersion", NEW."config", NEW."configDigest", NEW."dependencyDigest",
    NEW."displaySnapshot", NEW."changeSummary", NEW."sourceDraftId", NEW."compatibilityReport",
    NEW."createdByUserId", NEW."createdAt", NEW."publishedAt"
  ) IS DISTINCT FROM (
    OLD."id", OLD."spaceId", OLD."botId", OLD."revisionNumber",
    OLD."configSchemaVersion", OLD."config", OLD."configDigest", OLD."dependencyDigest",
    OLD."displaySnapshot", OLD."changeSummary", OLD."sourceDraftId", OLD."compatibilityReport",
    OLD."createdByUserId", OLD."createdAt", OLD."publishedAt"
  ) THEN
    RAISE EXCEPTION 'BotRevision fields are immutable; only status may be updated';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "bot_revisions_immutable"
  BEFORE UPDATE ON "bot_revisions"
  FOR EACH ROW EXECUTE FUNCTION bot_revisions_immutable();

ALTER TABLE "bot_revisions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY bot_revisions_tenant ON "bot_revisions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY bot_revisions_system ON "bot_revisions"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "bot_revision_operations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY bot_revision_operations_tenant ON "bot_revision_operations"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY bot_revision_operations_system ON "bot_revision_operations"
  USING ((SELECT app_rls_bypass()));
