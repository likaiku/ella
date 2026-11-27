-- The cursor index covers this prefix; drop the redundant index without blocking audit writes.
DROP INDEX CONCURRENTLY IF EXISTS "audit_events_organizationId_createdAt_idx";
