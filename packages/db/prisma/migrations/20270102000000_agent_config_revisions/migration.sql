-- Additive Agent config draft/revision storage. Existing Bot behavior remains readable.
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "publishedRevisionId" TEXT;
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMPTZ(3);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bots_id_spaceId_unique') THEN
    ALTER TABLE "bots" ADD CONSTRAINT "bots_id_spaceId_unique" UNIQUE ("id", "spaceId");
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "bot_revisions" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "revisionNumber" INTEGER NOT NULL,
  "schemaVersion" INTEGER NOT NULL,
  "config" JSONB NOT NULL,
  "configDigest" TEXT NOT NULL,
  "dependencySnapshot" JSONB,
  "validationReport" JSONB,
  "changeSummary" TEXT,
  "publishedByUserId" TEXT NOT NULL,
  "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "status" TEXT NOT NULL DEFAULT 'published',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bot_revisions_bot_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE,
  CONSTRAINT "bot_revisions_bot_number_unique" UNIQUE ("botId", "revisionNumber"),
  CONSTRAINT "bot_revisions_id_bot_space_unique" UNIQUE ("id", "botId", "spaceId")
);

CREATE INDEX IF NOT EXISTS "bot_revisions_space_bot_published_idx"
  ON "bot_revisions"("spaceId", "botId", "publishedAt");

CREATE TABLE IF NOT EXISTS "bot_drafts" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "updatedByUserId" TEXT NOT NULL,
  "revisionCounter" INTEGER NOT NULL DEFAULT 0,
  "config" JSONB NOT NULL,
  "baseRevisionId" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "bot_drafts_bot_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE,
  CONSTRAINT "bot_drafts_base_revision_fkey" FOREIGN KEY ("baseRevisionId", "botId", "spaceId") REFERENCES "bot_revisions"("id", "botId", "spaceId") ON DELETE CASCADE,
  CONSTRAINT "bot_drafts_bot_unique" UNIQUE ("botId"),
  CONSTRAINT "bot_drafts_bot_space_unique" UNIQUE ("botId", "spaceId"),
  CONSTRAINT "bot_drafts_id_bot_space_unique" UNIQUE ("id", "botId", "spaceId")
);

CREATE INDEX IF NOT EXISTS "bot_drafts_space_bot_idx" ON "bot_drafts"("spaceId", "botId");

CREATE TABLE IF NOT EXISTS "bot_revision_operations" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "revisionId" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bot_revision_operations_revision_fkey" FOREIGN KEY ("revisionId", "botId", "spaceId") REFERENCES "bot_revisions"("id", "botId", "spaceId") ON DELETE CASCADE,
  CONSTRAINT "bot_revision_operations_request_unique" UNIQUE ("botId", "requestKey"),
  CONSTRAINT "bot_revision_operations_id_bot_space_unique" UNIQUE ("id", "botId", "spaceId")
);

CREATE INDEX IF NOT EXISTS "bot_revision_operations_space_bot_created_idx"
  ON "bot_revision_operations"("spaceId", "botId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bots_published_revision_fkey') THEN
    ALTER TABLE "bots" ADD CONSTRAINT "bots_published_revision_fkey"
      FOREIGN KEY ("publishedRevisionId", "id", "spaceId")
      REFERENCES "bot_revisions"("id", "botId", "spaceId") ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION reject_bot_revision_config_mutation() RETURNS trigger AS $$
BEGIN
  IF (
    NEW."spaceId", NEW."botId", NEW."revisionNumber", NEW."schemaVersion", NEW."config",
    NEW."configDigest", NEW."dependencySnapshot", NEW."validationReport", NEW."publishedByUserId",
    NEW."publishedAt", NEW."createdAt"
  ) IS DISTINCT FROM (
    OLD."spaceId", OLD."botId", OLD."revisionNumber", OLD."schemaVersion", OLD."config",
    OLD."configDigest", OLD."dependencySnapshot", OLD."validationReport", OLD."publishedByUserId",
    OLD."publishedAt", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'bot revision configuration is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS bot_revisions_config_immutable ON "bot_revisions";
CREATE TRIGGER bot_revisions_config_immutable
  BEFORE UPDATE ON "bot_revisions"
  FOR EACH ROW EXECUTE FUNCTION reject_bot_revision_config_mutation();

ALTER TABLE "bot_revisions" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_revisions' AND policyname = 'bot_revisions_tenant') THEN
    CREATE POLICY bot_revisions_tenant ON "bot_revisions"
      USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_revisions' AND policyname = 'bot_revisions_system') THEN
    CREATE POLICY bot_revisions_system ON "bot_revisions"
      USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "bot_drafts" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_drafts' AND policyname = 'bot_drafts_tenant') THEN
    CREATE POLICY bot_drafts_tenant ON "bot_drafts"
      USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_drafts' AND policyname = 'bot_drafts_system') THEN
    CREATE POLICY bot_drafts_system ON "bot_drafts"
      USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "bot_revision_operations" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_revision_operations' AND policyname = 'bot_revision_operations_tenant') THEN
    CREATE POLICY bot_revision_operations_tenant ON "bot_revision_operations"
      USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_revision_operations' AND policyname = 'bot_revision_operations_system') THEN
    CREATE POLICY bot_revision_operations_system ON "bot_revision_operations"
      USING ((SELECT app_rls_bypass()));
  END IF;
END $$;
