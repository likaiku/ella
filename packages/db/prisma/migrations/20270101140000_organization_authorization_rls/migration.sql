-- Derive organization scope from a real Space membership, never from a caller-supplied organization id.
CREATE OR REPLACE FUNCTION public.app_current_organization_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT membership."organizationId"
  FROM public."space_members" AS membership
  WHERE membership."spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND membership."userId" = NULLIF(current_setting('app.user_id', true), '')
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.app_is_organization_member(target_organization_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."member" AS membership
    WHERE membership."organizationId" = target_organization_id
      AND target_organization_id = public.app_current_organization_id()
      AND membership."userId" = NULLIF(current_setting('app.user_id', true), '')
  )
$$;

CREATE OR REPLACE FUNCTION public.app_is_organization_owner(target_organization_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."member" AS membership
    WHERE membership."organizationId" = target_organization_id
      AND target_organization_id = public.app_current_organization_id()
      AND membership."userId" = NULLIF(current_setting('app.user_id', true), '')
      AND membership."role" = 'owner'
  )
$$;

CREATE OR REPLACE FUNCTION public.app_can_manage_organization(target_organization_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."member" AS membership
    WHERE membership."organizationId" = target_organization_id
      AND target_organization_id = public.app_current_organization_id()
      AND membership."userId" = NULLIF(current_setting('app.user_id', true), '')
      AND membership."role" IN ('owner', 'admin')
  )
$$;

CREATE OR REPLACE FUNCTION public.app_owns_space(target_space_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."space_members" AS membership
    WHERE membership."spaceId" = target_space_id
      AND membership."userId" = NULLIF(current_setting('app.user_id', true), '')
      AND membership."organizationId" = public.app_current_organization_id()
  )
$$;

CREATE OR REPLACE FUNCTION public.app_is_custom_authorization_role(
  target_role_id text,
  target_organization_id text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public."authorization_roles" AS role
    WHERE role."id" = target_role_id
      AND role."organizationId" = target_organization_id
      AND target_organization_id = public.app_current_organization_id()
      AND role."kind" = 'custom'
  )
$$;

REVOKE ALL ON FUNCTION public.app_current_organization_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_is_organization_member(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_is_organization_owner(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_can_manage_organization(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_owns_space(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_is_custom_authorization_role(text, text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ella_app') THEN
    GRANT EXECUTE ON FUNCTION public.app_current_organization_id() TO ella_app;
    GRANT EXECUTE ON FUNCTION public.app_is_organization_member(text) TO ella_app;
    GRANT EXECUTE ON FUNCTION public.app_is_organization_owner(text) TO ella_app;
    GRANT EXECUTE ON FUNCTION public.app_can_manage_organization(text) TO ella_app;
    GRANT EXECUTE ON FUNCTION public.app_owns_space(text) TO ella_app;
    GRANT EXECUTE ON FUNCTION public.app_is_custom_authorization_role(text, text) TO ella_app;
  END IF;
END $$;

ALTER TABLE "organization" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS organization_tenant ON "organization";
CREATE POLICY organization_tenant ON "organization"
  FOR SELECT USING ("id" = public.app_current_organization_id());
DROP POLICY IF EXISTS organization_system ON "organization";
CREATE POLICY organization_system ON "organization"
  USING ((SELECT app_rls_bypass()));
DROP POLICY IF EXISTS organization_owner_update ON "organization";
CREATE POLICY organization_owner_update ON "organization"
  FOR UPDATE USING (public.app_is_organization_owner("id"))
  WITH CHECK (public.app_is_organization_owner("id"));
DROP POLICY IF EXISTS organization_owner_delete ON "organization";
CREATE POLICY organization_owner_delete ON "organization"
  FOR DELETE USING (public.app_is_organization_owner("id"));

ALTER TABLE "member" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS member_tenant ON "member";
CREATE POLICY member_tenant ON "member"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
DROP POLICY IF EXISTS member_system ON "member";
CREATE POLICY member_system ON "member"
  USING ((SELECT app_rls_bypass()));
DROP POLICY IF EXISTS member_manager_update ON "member";
CREATE POLICY member_manager_update ON "member"
  FOR UPDATE USING (
    public.app_can_manage_organization("organizationId") AND "role" <> 'owner'
  ) WITH CHECK (
    public.app_can_manage_organization("organizationId") AND "role" <> 'owner'
  );
DROP POLICY IF EXISTS member_departure_delete ON "member";
CREATE POLICY member_departure_delete ON "member"
  FOR DELETE USING (
    ("userId" = NULLIF(current_setting('app.user_id', true), '')
      AND "organizationId" = public.app_current_organization_id() AND "role" <> 'owner')
    OR (public.app_can_manage_organization("organizationId") AND "role" <> 'owner')
  );

ALTER TABLE "spaces" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS spaces_tenant ON "spaces";
CREATE POLICY spaces_tenant ON "spaces"
  FOR SELECT USING (
    public.app_owns_space("id")
    OR ("organizationId" = public.app_current_organization_id()
      AND public.app_can_manage_organization("organizationId"))
  );
DROP POLICY IF EXISTS spaces_system ON "spaces";
CREATE POLICY spaces_system ON "spaces"
  USING ((SELECT app_rls_bypass()));
DROP POLICY IF EXISTS spaces_manager_insert ON "spaces";
CREATE POLICY spaces_manager_insert ON "spaces"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS spaces_manager_update ON "spaces";
CREATE POLICY spaces_manager_update ON "spaces"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS spaces_manager_delete ON "spaces";
CREATE POLICY spaces_manager_delete ON "spaces"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));

ALTER TABLE "space_members" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS space_members_tenant ON "space_members";
CREATE POLICY space_members_tenant ON "space_members"
  FOR SELECT USING (
    ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
      AND "organizationId" = public.app_current_organization_id())
    OR ("organizationId" = public.app_current_organization_id()
      AND public.app_can_manage_organization("organizationId"))
  );
DROP POLICY IF EXISTS space_members_system ON "space_members";
CREATE POLICY space_members_system ON "space_members"
  USING ((SELECT app_rls_bypass()));
DROP POLICY IF EXISTS space_members_manager_insert ON "space_members";
CREATE POLICY space_members_manager_insert ON "space_members"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS space_members_manager_update ON "space_members";
CREATE POLICY space_members_manager_update ON "space_members"
  FOR UPDATE USING (
    public.app_can_manage_organization("organizationId") AND "role" <> 'owner'
  ) WITH CHECK (
    public.app_can_manage_organization("organizationId") AND "role" <> 'owner'
  );
DROP POLICY IF EXISTS space_members_departure_delete ON "space_members";
CREATE POLICY space_members_departure_delete ON "space_members"
  FOR DELETE USING (
    ("userId" = NULLIF(current_setting('app.user_id', true), '')
      AND "organizationId" = public.app_current_organization_id())
    OR (public.app_can_manage_organization("organizationId") AND "role" <> 'owner')
  );

ALTER TABLE "invitation" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS invitation_tenant ON "invitation";
CREATE POLICY invitation_tenant ON "invitation"
  FOR SELECT USING (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS invitation_system ON "invitation";
CREATE POLICY invitation_system ON "invitation"
  USING ((SELECT app_rls_bypass()));
DROP POLICY IF EXISTS invitation_manager_insert ON "invitation";
CREATE POLICY invitation_manager_insert ON "invitation"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS invitation_manager_update ON "invitation";
CREATE POLICY invitation_manager_update ON "invitation"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS invitation_manager_delete ON "invitation";
CREATE POLICY invitation_manager_delete ON "invitation"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));

DROP POLICY IF EXISTS authorization_permissions_tenant ON "authorization_permissions";
CREATE POLICY authorization_permissions_tenant ON "authorization_permissions"
  FOR SELECT USING (public.app_current_organization_id() IS NOT NULL
    AND public.app_is_organization_member(public.app_current_organization_id()));

DROP POLICY IF EXISTS authorization_roles_tenant ON "authorization_roles";
CREATE POLICY authorization_roles_tenant ON "authorization_roles"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
DROP POLICY IF EXISTS authorization_roles_manager_insert ON "authorization_roles";
CREATE POLICY authorization_roles_manager_insert ON "authorization_roles"
  FOR INSERT WITH CHECK (
    public.app_can_manage_organization("organizationId") AND "kind" = 'custom'
  );
DROP POLICY IF EXISTS authorization_roles_manager_update ON "authorization_roles";
CREATE POLICY authorization_roles_manager_update ON "authorization_roles"
  FOR UPDATE USING (
    public.app_can_manage_organization("organizationId") AND "kind" = 'custom'
  ) WITH CHECK (
    public.app_can_manage_organization("organizationId") AND "kind" = 'custom'
  );
DROP POLICY IF EXISTS authorization_roles_manager_delete ON "authorization_roles";
CREATE POLICY authorization_roles_manager_delete ON "authorization_roles"
  FOR DELETE USING (
    public.app_can_manage_organization("organizationId") AND "kind" = 'custom'
  );

DROP POLICY IF EXISTS authorization_role_permissions_tenant ON "authorization_role_permissions";
CREATE POLICY authorization_role_permissions_tenant ON "authorization_role_permissions"
  FOR SELECT USING (EXISTS (
      SELECT 1 FROM public."authorization_roles" AS role
      WHERE role."id" = "authorization_role_permissions"."roleId"
        AND role."organizationId" = public.app_current_organization_id()
    ));
DROP POLICY IF EXISTS authorization_role_permissions_manager_insert ON "authorization_role_permissions";
CREATE POLICY authorization_role_permissions_manager_insert ON "authorization_role_permissions"
  FOR INSERT WITH CHECK (public.app_is_custom_authorization_role("roleId", public.app_current_organization_id())
    AND public.app_can_manage_organization(public.app_current_organization_id()));
DROP POLICY IF EXISTS authorization_role_permissions_manager_update ON "authorization_role_permissions";
CREATE POLICY authorization_role_permissions_manager_update ON "authorization_role_permissions"
  FOR UPDATE USING (public.app_is_custom_authorization_role("roleId", public.app_current_organization_id())
    AND public.app_can_manage_organization(public.app_current_organization_id()))
  WITH CHECK (public.app_is_custom_authorization_role("roleId", public.app_current_organization_id())
    AND public.app_can_manage_organization(public.app_current_organization_id()));
DROP POLICY IF EXISTS authorization_role_permissions_manager_delete ON "authorization_role_permissions";
CREATE POLICY authorization_role_permissions_manager_delete ON "authorization_role_permissions"
  FOR DELETE USING (public.app_is_custom_authorization_role("roleId", public.app_current_organization_id())
    AND public.app_can_manage_organization(public.app_current_organization_id()));

DROP POLICY IF EXISTS authorization_departments_tenant ON "authorization_departments";
CREATE POLICY authorization_departments_tenant ON "authorization_departments"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
DROP POLICY IF EXISTS authorization_departments_manager_insert ON "authorization_departments";
CREATE POLICY authorization_departments_manager_insert ON "authorization_departments"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS authorization_departments_manager_update ON "authorization_departments";
CREATE POLICY authorization_departments_manager_update ON "authorization_departments"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS authorization_departments_manager_delete ON "authorization_departments";
CREATE POLICY authorization_departments_manager_delete ON "authorization_departments"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));

DROP POLICY IF EXISTS authorization_member_roles_tenant ON "authorization_member_roles";
CREATE POLICY authorization_member_roles_tenant ON "authorization_member_roles"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
DROP POLICY IF EXISTS authorization_member_roles_manager_insert ON "authorization_member_roles";
CREATE POLICY authorization_member_roles_manager_insert ON "authorization_member_roles"
  FOR INSERT WITH CHECK (
    public.app_can_manage_organization("organizationId")
    AND public.app_is_custom_authorization_role("roleId", "organizationId")
  );
DROP POLICY IF EXISTS authorization_member_roles_manager_update ON "authorization_member_roles";
CREATE POLICY authorization_member_roles_manager_update ON "authorization_member_roles"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (
    public.app_can_manage_organization("organizationId")
    AND public.app_is_custom_authorization_role("roleId", "organizationId")
  );
DROP POLICY IF EXISTS authorization_member_roles_manager_delete ON "authorization_member_roles";
CREATE POLICY authorization_member_roles_manager_delete ON "authorization_member_roles"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));

DROP POLICY IF EXISTS authorization_member_departments_tenant ON "authorization_member_departments";
CREATE POLICY authorization_member_departments_tenant ON "authorization_member_departments"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
DROP POLICY IF EXISTS authorization_member_departments_manager_insert ON "authorization_member_departments";
CREATE POLICY authorization_member_departments_manager_insert ON "authorization_member_departments"
  FOR INSERT WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS authorization_member_departments_manager_update ON "authorization_member_departments";
CREATE POLICY authorization_member_departments_manager_update ON "authorization_member_departments"
  FOR UPDATE USING (public.app_can_manage_organization("organizationId"))
  WITH CHECK (public.app_can_manage_organization("organizationId"));
DROP POLICY IF EXISTS authorization_member_departments_manager_delete ON "authorization_member_departments";
CREATE POLICY authorization_member_departments_manager_delete ON "authorization_member_departments"
  FOR DELETE USING (public.app_can_manage_organization("organizationId"));

DROP POLICY IF EXISTS authorization_policy_states_tenant ON "authorization_policy_states";
CREATE POLICY authorization_policy_states_tenant ON "authorization_policy_states"
  FOR SELECT USING ("organizationId" = public.app_current_organization_id());
