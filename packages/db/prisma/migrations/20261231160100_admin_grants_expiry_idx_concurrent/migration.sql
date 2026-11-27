-- Sole statement so CREATE INDEX CONCURRENTLY runs outside an implicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "admin_grants_expiresAt_idx" ON "admin_grants"("expiresAt");
