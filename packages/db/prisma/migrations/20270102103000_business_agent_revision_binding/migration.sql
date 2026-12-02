-- V9 Task 4: business agent publish binding (additive).
-- Spec: .trae/specs/business-agent-v9/tasks.md
-- bot_revisions already exists from 20270101210000_bot_revisions. This migration
-- adds the (id, spaceId) key the binding foreign key needs, and the binding tables.

CREATE UNIQUE INDEX "bot_revisions_id_spaceId_key" ON "bot_revisions"("id", "spaceId");

CREATE TABLE "bot_revision_business_profiles" (
    "revisionId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "businessProfileVersionId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bot_revision_business_profiles_pkey" PRIMARY KEY ("revisionId")
);

CREATE TABLE "business_agent_workflows" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "workflowDefinitionId" TEXT NOT NULL,
    "workflowVersionId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_agent_workflows_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_agent_workflows_botId_workflowDefinitionId_key" ON "business_agent_workflows"("botId", "workflowDefinitionId");
CREATE UNIQUE INDEX "business_agent_workflows_id_spaceId_key" ON "business_agent_workflows"("id", "spaceId");
CREATE INDEX "business_agent_workflows_spaceId_enabled_idx" ON "business_agent_workflows"("spaceId", "enabled");

ALTER TABLE "bot_revision_business_profiles" ADD CONSTRAINT "bot_revision_business_profiles_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "bot_revision_business_profiles_revisionId_spaceId_key" ON "bot_revision_business_profiles"("revisionId", "spaceId");
ALTER TABLE "bot_revision_business_profiles" ADD CONSTRAINT "bot_revision_business_profiles_revisionId_spaceId_fkey" FOREIGN KEY ("revisionId", "spaceId") REFERENCES "bot_revisions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bot_revision_business_profiles" ADD CONSTRAINT "bot_revision_business_profiles_businessProfileVersionId_spaceId_fkey" FOREIGN KEY ("businessProfileVersionId", "spaceId") REFERENCES "business_profile_versions"("id", "spaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "business_agent_workflows" ADD CONSTRAINT "business_agent_workflows_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_agent_workflows" ADD CONSTRAINT "business_agent_workflows_botId_spaceId_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_agent_workflows" ADD CONSTRAINT "business_agent_workflows_workflowDefinitionId_spaceId_fkey" FOREIGN KEY ("workflowDefinitionId", "spaceId") REFERENCES "workflow_definitions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_agent_workflows" ADD CONSTRAINT "business_agent_workflows_workflowVersionId_spaceId_fkey" FOREIGN KEY ("workflowVersionId", "spaceId") REFERENCES "workflow_versions"("id", "spaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION bot_revision_business_profile_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'BotRevisionBusinessProfile is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER bot_revision_business_profile_immutable BEFORE UPDATE ON "bot_revision_business_profiles"
  FOR EACH ROW EXECUTE FUNCTION bot_revision_business_profile_immutable();

ALTER TABLE "bot_revision_business_profiles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY bot_revision_business_profiles_tenant ON "bot_revision_business_profiles"
  USING (EXISTS (
    SELECT 1 FROM "bot_revisions" r
    WHERE r."id" = "bot_revision_business_profiles"."revisionId"
      AND r."spaceId" = "bot_revision_business_profiles"."spaceId"
      AND r."spaceId" = NULLIF(current_setting('app.space_id', true), '')
  ));
CREATE POLICY bot_revision_business_profiles_system ON "bot_revision_business_profiles"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "business_agent_workflows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_agent_workflows_tenant ON "business_agent_workflows"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY business_agent_workflows_system ON "business_agent_workflows"
  USING ((SELECT app_rls_bypass()));
