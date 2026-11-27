-- The forwarding cursor index covers this prefix; drop the redundant index without blocking writes.
DROP INDEX CONCURRENTLY IF EXISTS "audit_events_createdAt_idx";
