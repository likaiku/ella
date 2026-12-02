-- V9 Task 2: business profile tables (additive). Spec: .trae/specs/business-agent-v9/tasks.md.
-- Additive only: the previous release never reads these tables. Every row carries spaceId;
-- child foreign keys bind parent id to the same space.
-- bots(id, spaceId) is already unique from 20270101200000_bot_drafts.

CREATE TABLE "business_profiles" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "currentVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_profiles_botId_key" ON "business_profiles"("botId");
CREATE UNIQUE INDEX "business_profiles_botId_spaceId_key" ON "business_profiles"("botId", "spaceId");
CREATE UNIQUE INDEX "business_profiles_id_spaceId_key" ON "business_profiles"("id", "spaceId");
CREATE INDEX "business_profiles_spaceId_idx" ON "business_profiles"("spaceId");

CREATE TABLE "business_profile_versions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "profile" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_profile_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_profile_versions_profileId_versionNumber_key" ON "business_profile_versions"("profileId", "versionNumber");
CREATE UNIQUE INDEX "business_profile_versions_id_profileId_spaceId_key" ON "business_profile_versions"("id", "profileId", "spaceId");
CREATE UNIQUE INDEX "business_profile_versions_id_spaceId_key" ON "business_profile_versions"("id", "spaceId");
CREATE INDEX "business_profile_versions_spaceId_status_idx" ON "business_profile_versions"("spaceId", "status");

ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_botId_spaceId_fkey" FOREIGN KEY ("botId", "spaceId") REFERENCES "bots"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_currentVersionId_spaceId_fkey" FOREIGN KEY ("currentVersionId", "spaceId") REFERENCES "business_profile_versions"("id", "spaceId") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "business_profile_versions" ADD CONSTRAINT "business_profile_versions_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_profile_versions" ADD CONSTRAINT "business_profile_versions_profileId_spaceId_fkey" FOREIGN KEY ("profileId", "spaceId") REFERENCES "business_profiles"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_profile_versions" ADD CONSTRAINT "business_profile_versions_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION business_profile_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' IS DISTINCT FROM to_jsonb(OLD) - 'status' THEN
    RAISE EXCEPTION 'BusinessProfileVersion is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER business_profile_version_immutable BEFORE UPDATE ON "business_profile_versions"
  FOR EACH ROW EXECUTE FUNCTION business_profile_version_immutable();

ALTER TABLE "business_profiles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_profiles_tenant ON "business_profiles"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY business_profiles_system ON "business_profiles"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "business_profile_versions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY business_profile_versions_tenant ON "business_profile_versions"
  USING (EXISTS (
    SELECT 1 FROM "business_profiles" p
    WHERE p."id" = "business_profile_versions"."profileId"
      AND p."spaceId" = "business_profile_versions"."spaceId"
      AND p."spaceId" = NULLIF(current_setting('app.space_id', true), '')
  ));
CREATE POLICY business_profile_versions_system ON "business_profile_versions"
  USING ((SELECT app_rls_bypass()));
