-- Explicit application-connection probes. Existing rows remain unproven until checked.
ALTER TABLE "connections"
  ADD COLUMN "healthStatus" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "healthMessage" TEXT,
  ADD COLUMN "healthCheckedAt" TIMESTAMP(3),
  ADD COLUMN "healthLastSuccessAt" TIMESTAMP(3),
  ADD COLUMN "healthRevision" INTEGER NOT NULL DEFAULT 0;

-- Authorization and lifecycle changes invalidate a probe, including writes from older API
-- releases that do not know the health columns. Health-only updates leave the revision intact.
CREATE FUNCTION connections_invalidate_health() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status"
    OR NEW."providerRef" IS DISTINCT FROM OLD."providerRef"
    OR NEW."secretId" IS DISTINCT FROM OLD."secretId"
    OR NEW."metadata" IS DISTINCT FROM OLD."metadata" THEN
    NEW."healthStatus" := 'unknown';
    NEW."healthMessage" := NULL;
    NEW."healthCheckedAt" := NULL;
    NEW."healthLastSuccessAt" := NULL;
    NEW."healthRevision" := OLD."healthRevision" + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER connections_invalidate_health
  BEFORE UPDATE ON "connections"
  FOR EACH ROW
  EXECUTE FUNCTION connections_invalidate_health();
