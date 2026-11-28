ALTER TABLE "runs" ADD COLUMN "policySnapshot" JSONB;
ALTER TABLE "external_effects"
  ADD COLUMN "approvedByUserId" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "approvalBotId" TEXT,
  ADD COLUMN "approvalToolName" TEXT,
  ADD COLUMN "approvalManifestVersion" INTEGER,
  ADD COLUMN "approvalRequestedToolName" TEXT,
  ADD COLUMN "approvalRequestedManifestVersion" INTEGER,
  ADD COLUMN "approvalRequestHash" TEXT,
  ADD COLUMN "approvalDestination" TEXT;
