DROP POLICY IF EXISTS space_members_self_update ON public.space_members;
CREATE POLICY space_members_self_update ON public.space_members
  FOR UPDATE
  USING (
    "userId" = NULLIF(current_setting('app.user_id', true), '')
    AND "organizationId" = public.app_current_organization_id()
  )
  WITH CHECK (
    "userId" = NULLIF(current_setting('app.user_id', true), '')
    AND "organizationId" = public.app_current_organization_id()
  );

CREATE OR REPLACE FUNCTION public.app_guard_space_member_self_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF COALESCE(current_setting('app.rls_bypass', true), 'off') <> 'on'
    AND NEW."userId" = NULLIF(current_setting('app.user_id', true), '')
    AND ROW(NEW."id", NEW."organizationId", NEW."spaceId", NEW."userId", NEW."role", NEW."createdAt")
      IS DISTINCT FROM ROW(OLD."id", OLD."organizationId", OLD."spaceId", OLD."userId", OLD."role", OLD."createdAt")
  THEN
    RAISE EXCEPTION 'Space members cannot modify their own membership'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS space_members_guard_self_update ON public.space_members;
CREATE TRIGGER space_members_guard_self_update
  BEFORE UPDATE ON public.space_members
  FOR EACH ROW EXECUTE FUNCTION public.app_guard_space_member_self_update();
