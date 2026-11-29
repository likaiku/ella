CREATE UNIQUE INDEX "organization_integration_resources_id_organizationId_key" ON "organization_integration_resources"("id", "organizationId");

CREATE TABLE "organization_integration_credentials" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "integrationId" TEXT NOT NULL,
  "credentialType" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "version" INTEGER NOT NULL DEFAULT 0,
  "ciphertext" TEXT,
  "expiresAt" TIMESTAMP(3),
  "rotatedAt" TIMESTAMP(3),
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "organization_integration_credentials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_integration_credentials_type_check" CHECK ("credentialType" IN ('oauth', 'api_key')),
  CONSTRAINT "organization_integration_credentials_status_check" CHECK ("status" IN ('pending', 'active', 'expired', 'revoked', 'error')),
  CONSTRAINT "organization_integration_credentials_version_check" CHECK ("version" >= 0),
  CONSTRAINT "organization_integration_credentials_cipher_check" CHECK ("ciphertext" IS NULL OR length("ciphertext") > 0),
  CONSTRAINT "organization_integration_credentials_active_secret_check" CHECK ("status" <> 'active' OR "ciphertext" IS NOT NULL),
  CONSTRAINT "organization_integration_credentials_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_credentials_integration_fkey" FOREIGN KEY ("integrationId", "organizationId") REFERENCES "organization_integration_resources"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_credentials_creator_fkey" FOREIGN KEY ("organizationId", "createdBy") REFERENCES "member"("organizationId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organization_integration_credentials_updater_fkey" FOREIGN KEY ("organizationId", "updatedBy") REFERENCES "member"("organizationId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "organization_integration_credentials_integration_type_key" ON "organization_integration_credentials"("integrationId", "credentialType");
CREATE INDEX "organization_integration_credentials_organizationId_status_idx" ON "organization_integration_credentials"("organizationId", "status");

ALTER TABLE "organization_integration_credentials" ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_integration_credentials_tenant ON "organization_integration_credentials"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
CREATE POLICY organization_integration_credentials_system ON "organization_integration_credentials"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY organization_integration_credentials_manager_insert ON "organization_integration_credentials"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_credentials_manager_update ON "organization_integration_credentials"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_integration_credentials_manager_delete ON "organization_integration_credentials"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));
