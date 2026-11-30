-- Additive run/attempt revision binding. Existing runs stay LEGACY_UNPINNED.
ALTER TABLE "runs"
  ADD COLUMN IF NOT EXISTS "agentRevisionId" TEXT,
  ADD COLUMN IF NOT EXISTS "agentConfigDigest" TEXT,
  ADD COLUMN IF NOT EXISTS "agentConfigSchemaVersion" INTEGER,
  ADD COLUMN IF NOT EXISTS "agentRevisionNumber" INTEGER,
  ADD COLUMN IF NOT EXISTS "agentBindingStatus" TEXT NOT NULL DEFAULT 'LEGACY_UNPINNED',
  ADD COLUMN IF NOT EXISTS "agentBoundAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "agentCompiledDigest" TEXT,
  ADD COLUMN IF NOT EXISTS "agentDependencySnapshot" JSONB;

ALTER TABLE "attempts"
  ADD COLUMN IF NOT EXISTS "agentRevisionId" TEXT,
  ADD COLUMN IF NOT EXISTS "agentCompiledDigest" TEXT,
  ADD COLUMN IF NOT EXISTS "dependencyResolutionDigest" TEXT;

CREATE INDEX IF NOT EXISTS "runs_botId_agentRevisionId_createdAt_idx"
  ON "runs"("botId", "agentRevisionId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'runs_agentRevisionId_botId_spaceId_fkey') THEN
    ALTER TABLE "runs" ADD CONSTRAINT "runs_agentRevisionId_botId_spaceId_fkey"
      FOREIGN KEY ("agentRevisionId", "botId", "spaceId")
      REFERENCES "bot_revisions"("id", "botId", "spaceId") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;
END $$;
