-- Sole statement so the audit journal remains writable while its forwarding cursor index is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_events_created_id_idx" ON "audit_events"("createdAt" DESC, "id" DESC);
