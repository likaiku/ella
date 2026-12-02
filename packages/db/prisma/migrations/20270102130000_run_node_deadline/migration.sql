-- V6 agent and tool node timeout: earlier Run deadline. Null keeps the product lifetime.
ALTER TABLE "runs" ADD COLUMN "deadlineAt" TIMESTAMP(3);

CREATE INDEX "runs_deadline_at_idx" ON "runs" ("deadlineAt") WHERE "deadlineAt" IS NOT NULL;
