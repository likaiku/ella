-- Plugin and tool-source installs follow the same visibility as skills and MCP servers:
-- the space they were added in, every space of their owner, or further chosen spaces.
-- Additive policies. The previous release already sets app.space_id, app.user_id, and the
-- system bypass around these queries.

ALTER TABLE "capability_installs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY capability_installs_tenant ON "capability_installs"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY capability_installs_system ON "capability_installs"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY capability_installs_available ON "capability_installs"
  USING (
    "userId" = NULLIF(current_setting('app.user_id', true), '')
    AND (
      "allSpaces"
      OR EXISTS (
        SELECT 1 FROM "capability_install_spaces" a
        WHERE a."installId" = "capability_installs"."id"
          AND a."spaceId" = NULLIF(current_setting('app.space_id', true), '')
      )
    )
  );
