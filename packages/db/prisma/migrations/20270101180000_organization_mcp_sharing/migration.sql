-- An MCP server can belong to an organization integration. It then takes its
-- credential from the organization's active integration credential and reaches
-- every member of that organization, not only the person who configured it.
ALTER TABLE "mcp_servers" ADD COLUMN "integrationId" TEXT;

ALTER TABLE "mcp_servers"
  ADD CONSTRAINT "mcp_servers_integration_fkey"
  FOREIGN KEY ("integrationId") REFERENCES "organization_integration_resources"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "mcp_servers_integrationId_key" ON "mcp_servers"("integrationId");

-- An organization server never carries a personal secret.
ALTER TABLE "mcp_servers"
  ADD CONSTRAINT "mcp_servers_integration_secret_check"
  CHECK (NOT ("integrationId" IS NOT NULL AND "secretId" IS NOT NULL));

-- Permissive: members reach their organization's servers from any space, beside
-- the existing personal policies.
CREATE POLICY mcp_servers_organization ON "mcp_servers"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "organization_integration_resources" r
      WHERE r."id" = "mcp_servers"."integrationId"
        AND r."organizationId" = public.app_current_organization_id()
    )
  );
