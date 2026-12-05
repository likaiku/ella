-- V9 Task 8: business approval policies and multi-approver effects (additive).
-- The previous release never reads these tables or columns. Every row carries spaceId;
-- the approval child binds its effect id to the same space.

ALTER TABLE "external_effects"
  ADD COLUMN "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "approvalSummary" TEXT;

CREATE UNIQUE INDEX "external_effects_id_spaceId_key" ON "external_effects"("id", "spaceId");

CREATE TABLE "business_approval_policies" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "approvalModes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_approval_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_approval_policies_spaceId_key" ON "business_approval_policies"("spaceId");
CREATE INDEX "business_approval_policies_spaceId_idx" ON "business_approval_policies"("spaceId");

CREATE TABLE "external_effect_approvals" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "effectId" TEXT NOT NULL,
    "approverUserId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_effect_approvals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "external_effect_approvals_effectId_approverUserId_key" ON "external_effect_approvals"("effectId", "approverUserId");
CREATE INDEX "external_effect_approvals_spaceId_effectId_idx" ON "external_effect_approvals"("spaceId", "effectId");

ALTER TABLE "business_approval_policies" ADD CONSTRAINT "business_approval_policies_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_effect_approvals" ADD CONSTRAINT "external_effect_approvals_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_effect_approvals" ADD CONSTRAINT "external_effect_approvals_effectId_spaceId_fkey" FOREIGN KEY ("effectId", "spaceId") REFERENCES "external_effects"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_effect_approvals" ADD CONSTRAINT "external_effect_approvals_approverUserId_fkey" FOREIGN KEY ("approverUserId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "business_approval_policies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_approval_policies_tenant ON "business_approval_policies"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY business_approval_policies_system ON "business_approval_policies"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "external_effect_approvals" ENABLE ROW LEVEL SECURITY;
CREATE POLICY external_effect_approvals_tenant ON "external_effect_approvals"
  USING (EXISTS (
    SELECT 1 FROM "external_effects" e
    WHERE e."id" = "external_effect_approvals"."effectId"
      AND e."spaceId" = "external_effect_approvals"."spaceId"
      AND e."spaceId" = NULLIF(current_setting('app.space_id', true), '')
  ));
CREATE POLICY external_effect_approvals_system ON "external_effect_approvals"
  USING ((SELECT app_rls_bypass()));
