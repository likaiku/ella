-- Workflow gray-rollout quotas: per-Space and per-organization limits (additive).
-- Both columns are nullable JSON, so the previous release and every existing row are unaffected.

ALTER TABLE "organization" ADD COLUMN "workflowQuota" JSONB;
ALTER TABLE "spaces" ADD COLUMN "workflowQuota" JSONB;
