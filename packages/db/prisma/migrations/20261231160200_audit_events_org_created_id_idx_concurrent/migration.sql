-- Sole statement so the audit journal remains writable while its cursor index is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_events_org_created_id_idx" ON "audit_events"("organizationId", "createdAt" DESC, "id" DESC);
