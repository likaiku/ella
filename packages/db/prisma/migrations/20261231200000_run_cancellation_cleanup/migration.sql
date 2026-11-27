-- Additive: cancellations committed by the previous release have no cleanup snapshot.
ALTER TABLE "run_control_requests"
    ADD COLUMN "cleanup" JSONB,
    ADD COLUMN "cleanupCompletedAt" TIMESTAMP(3);

CREATE INDEX "run_control_requests_pending_cleanup_idx"
    ON "run_control_requests"("createdAt", "id")
    WHERE "action" = 'cancel' AND "cleanup" IS NOT NULL AND "cleanupCompletedAt" IS NULL;
