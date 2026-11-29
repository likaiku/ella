CREATE TABLE "organization_integration_resources" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "catalogKey" TEXT NOT NULL,
  "providerIdentity" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "configRevision" INTEGER NOT NULL DEFAULT 1,
  "safetyConfig" JSONB NOT NULL DEFAULT '{}',
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "organization_integration_resources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_integration_resources_status_check" CHECK ("status" IN ('pending', 'connected', 'disabled', 'error')),
  CONSTRAINT "organization_integration_resources_kind_check" CHECK ("kind" IN ('managed', 'mcp', 'openapi', 'graphql')),
  CONSTRAINT "organization_integration_resources_revision_check" CHECK ("configRevision" > 0),
  CONSTRAINT "organization_integration_resources_safety_check" CHECK (jsonb_typeof("safetyConfig") = 'object'),
  CONSTRAINT "organization_integration_resources_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_resources_creator_fkey" FOREIGN KEY ("organizationId", "createdBy") REFERENCES "member"("organizationId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_resources_updater_fkey" FOREIGN KEY ("organizationId", "updatedBy") REFERENCES "member"("organizationId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "organization_integration_resources_organizationId_status_idx" ON "organization_integration_resources"("organizationId", "status");
CREATE INDEX "organization_integration_resources_organizationId_kind_catalogKey_idx" ON "organization_integration_resources"("organizationId", "kind", "catalogKey");

ALTER TABLE "organization_integration_resources" ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_integration_resources_tenant ON "organization_integration_resources"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
CREATE POLICY organization_integration_resources_system ON "organization_integration_resources"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY organization_integration_resources_manager_insert ON "organization_integration_resources"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_resources_manager_update ON "organization_integration_resources"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_resources_manager_delete ON "organization_integration_resources"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));
