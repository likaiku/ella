-- Registrations name existing document families. Their bytes and version history stay in artifacts.
CREATE UNIQUE INDEX "artifacts_id_spaceId_key" ON "artifacts" ("id", "spaceId");
CREATE TABLE "organization_knowledge_documents" (
  "artifactId" text NOT NULL,
  "spaceId" text NOT NULL,
  "organizationId" text NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("artifactId", "spaceId"),
  FOREIGN KEY ("artifactId", "spaceId") REFERENCES "artifacts" ("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("spaceId", "organizationId") REFERENCES "spaces" ("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "organization_knowledge_documents_organizationId_spaceId_idx"
  ON "organization_knowledge_documents" ("organizationId", "spaceId");

ALTER TABLE "organization_knowledge_documents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_knowledge_documents_system ON "organization_knowledge_documents"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY organization_knowledge_documents_read ON "organization_knowledge_documents"
  FOR SELECT USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
                    AND public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_knowledge_documents_create ON "organization_knowledge_documents"
  FOR INSERT WITH CHECK ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
                    AND public.app_can_manage_organization("organizationId"));
CREATE POLICY organization_knowledge_documents_remove ON "organization_knowledge_documents"
  FOR DELETE USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
                    AND public.app_can_manage_organization("organizationId"));
