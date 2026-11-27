-- Additive: the previous release never reads this table.
CREATE TABLE "run_control_requests" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "run_control_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "run_control_requests_spaceId_actorId_action_idempotencyKey_key"
    ON "run_control_requests"("spaceId", "actorId", "action", "idempotencyKey");
CREATE INDEX "run_control_requests_spaceId_runId_createdAt_idx"
    ON "run_control_requests"("spaceId", "runId", "createdAt");

ALTER TABLE "run_control_requests"
    ADD CONSTRAINT "run_control_requests_spaceId_fkey"
    FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "run_control_requests"
    ADD CONSTRAINT "run_control_requests_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "run_control_requests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY run_control_requests_tenant ON "run_control_requests"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY run_control_requests_system ON "run_control_requests"
  USING ((SELECT app_rls_bypass()));
