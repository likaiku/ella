-- Additive first: the previous release can keep writing organization-scoped rows.
ALTER TABLE "audit_events" ALTER COLUMN "organizationId" DROP NOT NULL;
ALTER TABLE "audit_events" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'organization';
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_scope_check" CHECK ("scope" IN ('organization', 'platform')) NOT VALID;
ALTER TABLE "audit_events" VALIDATE CONSTRAINT "audit_events_scope_check";
-- The reserved marker keeps the previous release's non-null forwarding contract working.
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_org_scope_check" CHECK (
    ("scope" = 'organization' AND "organizationId" IS NOT NULL) OR
    ("scope" = 'platform' AND "organizationId" = 'platform' AND "spaceId" IS NULL)
  ) NOT VALID;
ALTER TABLE "audit_events" VALIDATE CONSTRAINT "audit_events_org_scope_check";

CREATE TABLE "admin_grants" (
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "expiresAt" TIMESTAMP(3),
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "admin_grants_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "admin_grants_role_check" CHECK ("role" IN ('admin', 'super_admin')),
  CONSTRAINT "admin_grants_user_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE
);
ALTER TABLE "admin_grants" ALTER COLUMN "permissions" SET NOT NULL;
