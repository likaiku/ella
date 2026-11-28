DROP INDEX "run_control_requests_pending_cleanup_idx";

CREATE INDEX "run_control_requests_pending_cleanup_idx"
    ON "run_control_requests"("createdAt", "id")
    WHERE "action" IN ('cancel', 'timeout')
      AND "cleanup" IS NOT NULL
      AND "cleanupCompletedAt" IS NULL;
