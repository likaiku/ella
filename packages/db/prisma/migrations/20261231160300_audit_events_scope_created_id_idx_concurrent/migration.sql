-- Sole statement so the audit journal remains writable while its scope index is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_events_scope_created_id_idx" ON "audit_events"("scope", "createdAt" DESC, "id" DESC);
