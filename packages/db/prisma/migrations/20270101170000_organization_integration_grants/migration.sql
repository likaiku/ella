INSERT INTO "authorization_permissions"("key", "description") VALUES
  ('integration:read', 'Read organization integrations'),
  ('integration:discover', 'Discover tools of organization integrations'),
  ('integration:use', 'Use organization integrations'),
  ('integration:manage', 'Manage organization integrations'),
  ('integration:share', 'Share organization integrations'),
  ('integration:rotate', 'Rotate organization integration credentials'),
  ('integration:revoke', 'Revoke organization integration credentials'),
  ('integration_tool:discover', 'Discover organization integration tools'),
  ('integration_tool:execute', 'Run organization integration tools'),
  ('integration_tool:execute_write', 'Run organization integration tools that write'),
  ('integration_tool:execute_external_send', 'Run organization integration tools that send externally'),
  ('integration_tool:execute_destructive', 'Run destructive organization integration tools')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "authorization_role_permissions"("roleId", "permissionKey", "scope")
SELECT r."id", v."permissionKey", v."scope"
FROM "authorization_roles" r
CROSS JOIN (VALUES
  ('owner', 'integration:read', 'organization'),
  ('owner', 'integration:discover', 'organization'),
  ('owner', 'integration:use', 'organization'),
  ('owner', 'integration:manage', 'organization'),
  ('owner', 'integration:share', 'organization'),
  ('owner', 'integration:rotate', 'organization'),
  ('owner', 'integration:revoke', 'organization'),
  ('owner', 'integration_tool:discover', 'space'),
  ('owner', 'integration_tool:execute', 'space'),
  ('owner', 'integration_tool:execute_write', 'space'),
  ('owner', 'integration_tool:execute_external_send', 'space'),
  ('owner', 'integration_tool:execute_destructive', 'space'),
  ('admin', 'integration:read', 'organization'),
  ('admin', 'integration:discover', 'organization'),
  ('admin', 'integration:use', 'organization'),
  ('admin', 'integration:manage', 'organization'),
  ('admin', 'integration:share', 'organization'),
  ('admin', 'integration:rotate', 'organization'),
  ('admin', 'integration:revoke', 'organization'),
  ('admin', 'integration_tool:discover', 'space'),
  ('admin', 'integration_tool:execute', 'space'),
  ('admin', 'integration_tool:execute_write', 'space'),
  ('admin', 'integration_tool:execute_external_send', 'space'),
  ('admin', 'integration_tool:execute_destructive', 'space'),
  ('member', 'integration:read', 'organization'),
  ('member', 'integration:discover', 'organization'),
  ('member', 'integration:use', 'organization'),
  ('member', 'integration_tool:discover', 'space'),
  ('member', 'integration_tool:execute', 'space')
) AS v("role", "permissionKey", "scope")
WHERE r."key" = v."role"
ON CONFLICT DO NOTHING;

CREATE TABLE "organization_integration_grants" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "integrationId" TEXT NOT NULL,
  "principalType" TEXT NOT NULL,
  "principalId" TEXT NOT NULL,
  "permissionMode" TEXT NOT NULL DEFAULT 'allow',
  "allowedTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "deniedTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "expiresAt" TIMESTAMP(3),
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "organization_integration_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_integration_grants_principal_check" CHECK ("principalType" IN ('role', 'department', 'member', 'agent', 'space')),
  CONSTRAINT "organization_integration_grants_mode_check" CHECK ("permissionMode" IN ('allow', 'deny')),
  CONSTRAINT "organization_integration_grants_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_grants_integration_fkey" FOREIGN KEY ("integrationId", "organizationId") REFERENCES "organization_integration_resources"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_grants_creator_fkey" FOREIGN KEY ("organizationId", "createdByUserId") REFERENCES "member"("organizationId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "organization_integration_grants_principal_mode_key" ON "organization_integration_grants"("integrationId", "principalType", "principalId", "permissionMode");
CREATE INDEX "organization_integration_grants_principal_idx" ON "organization_integration_grants"("integrationId", "principalType", "principalId");

ALTER TABLE "organization_integration_grants" ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_integration_grants_tenant ON "organization_integration_grants"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
CREATE POLICY organization_integration_grants_system ON "organization_integration_grants"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY organization_integration_grants_manager_insert ON "organization_integration_grants"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_grants_manager_update ON "organization_integration_grants"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_grants_manager_delete ON "organization_integration_grants"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));
