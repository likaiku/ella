ALTER TABLE "mcp_servers" ADD COLUMN "healthLastSuccessAt" TIMESTAMP(3);

UPDATE "mcp_servers"
SET "healthLastSuccessAt" = "healthCheckedAt"
WHERE "healthStatus" = 'ok' AND "healthCheckedAt" IS NOT NULL;
