-- Additive authorization model. Existing role strings and approval snapshots stay readable.
ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "authorizationSnapshot" JSONB;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_id_organization_unique') THEN
    ALTER TABLE "member" ADD CONSTRAINT "member_id_organization_unique" UNIQUE ("id", "organizationId");
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "authorization_permissions" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "description" TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS "authorization_roles" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_roles_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE,
  CONSTRAINT "authorization_roles_org_key_unique" UNIQUE ("organizationId", "key"),
  CONSTRAINT "authorization_roles_id_org_unique" UNIQUE ("id", "organizationId")
);

CREATE INDEX IF NOT EXISTS "authorization_roles_organization_idx" ON "authorization_roles"("organizationId");

CREATE TABLE IF NOT EXISTS "authorization_role_permissions" (
  "roleId" TEXT NOT NULL,
  "permissionKey" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  CONSTRAINT "authorization_role_permissions_pkey" PRIMARY KEY ("roleId", "permissionKey", "scope"),
  CONSTRAINT "authorization_role_permissions_role_fkey" FOREIGN KEY ("roleId") REFERENCES "authorization_roles"("id") ON DELETE CASCADE,
  CONSTRAINT "authorization_role_permissions_permission_fkey" FOREIGN KEY ("permissionKey") REFERENCES "authorization_permissions"("key") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "authorization_role_permissions_permission_idx" ON "authorization_role_permissions"("permissionKey");

CREATE TABLE IF NOT EXISTS "authorization_departments" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "parentId" TEXT,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_departments_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE,
  CONSTRAINT "authorization_departments_parent_fkey" FOREIGN KEY ("parentId", "organizationId") REFERENCES "authorization_departments"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "authorization_departments_id_org_unique" UNIQUE ("id", "organizationId"),
  CONSTRAINT "authorization_departments_org_name_unique" UNIQUE ("organizationId", "name")
);

CREATE INDEX IF NOT EXISTS "authorization_departments_org_parent_idx" ON "authorization_departments"("organizationId", "parentId");

CREATE TABLE IF NOT EXISTS "authorization_member_roles" (
  "memberId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_member_roles_pkey" PRIMARY KEY ("memberId", "roleId"),
  CONSTRAINT "authorization_member_roles_member_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE,
  CONSTRAINT "authorization_member_roles_role_fkey" FOREIGN KEY ("roleId", "organizationId") REFERENCES "authorization_roles"("id", "organizationId") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "authorization_member_roles_role_idx" ON "authorization_member_roles"("roleId");

CREATE TABLE IF NOT EXISTS "authorization_member_departments" (
  "memberId" TEXT NOT NULL,
  "departmentId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_member_departments_pkey" PRIMARY KEY ("memberId", "departmentId"),
  CONSTRAINT "authorization_member_departments_member_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE,
  CONSTRAINT "authorization_member_departments_department_fkey" FOREIGN KEY ("departmentId", "organizationId") REFERENCES "authorization_departments"("id", "organizationId") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "authorization_member_departments_department_idx" ON "authorization_member_departments"("departmentId");

CREATE TABLE IF NOT EXISTS "authorization_policy_states" (
  "organizationId" TEXT NOT NULL PRIMARY KEY,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_policy_states_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE
);

INSERT INTO "authorization_permissions"("key", "description") VALUES
  ('organization:read', 'Read organization information'),
  ('organization:manage', 'Manage organization settings'),
  ('organization:delete', 'Delete the organization'),
  ('organization:members:manage', 'Manage organization members and roles'),
  ('space:read', 'Read a Space'),
  ('space:manage', 'Manage Space settings'),
  ('space:members:manage', 'Manage Space members'),
  ('bot:create', 'Create bots'),
  ('bot:manage', 'Manage bots'),
  ('bot:delete', 'Delete bots'),
  ('bot:run', 'Run bots'),
  ('routine:manage', 'Manage routines'),
  ('routine:run', 'Run routines'),
  ('connection:manage', 'Manage connections'),
  ('connection:use', 'Use connections'),
  ('computer:manage', 'Manage computers'),
  ('computer:use', 'Use computers'),
  ('tool:use', 'Use tools without side effects'),
  ('tool:execute', 'Execute tools with side effects'),
  ('tool:approve', 'Approve tool calls'),
  ('approval:decide', 'Decide approvals'),
  ('audit:read', 'Read organization audit events')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "authorization_roles"("id", "organizationId", "key", "name", "kind", "createdAt", "updatedAt")
SELECT 'system:' || o."id" || ':' || v."key", o."id", v."key", v."name", 'system', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "organization" o
CROSS JOIN (VALUES
  ('owner', 'Owner'),
  ('admin', 'Admin'),
  ('member', 'Member'),
  ('guest', 'Guest')
) AS v("key", "name")
ON CONFLICT ("organizationId", "key") DO NOTHING;

INSERT INTO "authorization_role_permissions"("roleId", "permissionKey", "scope")
SELECT r."id", v."permissionKey", v."scope"
FROM "authorization_roles" r
CROSS JOIN (VALUES
  ('owner', 'organization:read', 'organization'),
  ('owner', 'organization:manage', 'organization'),
  ('owner', 'organization:delete', 'organization'),
  ('owner', 'organization:members:manage', 'organization'),
  ('owner', 'space:read', 'space'),
  ('owner', 'space:manage', 'space'),
  ('owner', 'space:members:manage', 'space'),
  ('owner', 'bot:create', 'space'),
  ('owner', 'bot:manage', 'space'),
  ('owner', 'bot:delete', 'space'),
  ('owner', 'bot:run', 'space'),
  ('owner', 'routine:manage', 'space'),
  ('owner', 'routine:run', 'space'),
  ('owner', 'connection:manage', 'space'),
  ('owner', 'connection:use', 'space'),
  ('owner', 'computer:manage', 'space'),
  ('owner', 'computer:use', 'space'),
  ('owner', 'tool:use', 'space'),
  ('owner', 'tool:execute', 'space'),
  ('owner', 'tool:approve', 'space'),
  ('owner', 'approval:decide', 'space'),
  ('owner', 'audit:read', 'organization'),
  ('admin', 'organization:read', 'organization'),
  ('admin', 'organization:manage', 'organization'),
  ('admin', 'organization:members:manage', 'organization'),
  ('admin', 'space:read', 'space'),
  ('admin', 'space:manage', 'space'),
  ('admin', 'space:members:manage', 'space'),
  ('admin', 'bot:create', 'space'),
  ('admin', 'bot:manage', 'space'),
  ('admin', 'bot:delete', 'space'),
  ('admin', 'bot:run', 'space'),
  ('admin', 'routine:manage', 'space'),
  ('admin', 'routine:run', 'space'),
  ('admin', 'connection:manage', 'space'),
  ('admin', 'connection:use', 'space'),
  ('admin', 'computer:manage', 'space'),
  ('admin', 'computer:use', 'space'),
  ('admin', 'tool:use', 'space'),
  ('admin', 'tool:execute', 'space'),
  ('admin', 'tool:approve', 'space'),
  ('admin', 'approval:decide', 'space'),
  ('admin', 'audit:read', 'organization'),
  ('member', 'organization:read', 'organization'),
  ('member', 'space:read', 'space'),
  ('member', 'bot:create', 'space'),
  ('member', 'bot:manage', 'own'),
  ('member', 'bot:delete', 'own'),
  ('member', 'bot:run', 'own'),
  ('member', 'routine:manage', 'own'),
  ('member', 'routine:run', 'own'),
  ('member', 'connection:manage', 'own'),
  ('member', 'connection:use', 'space'),
  ('member', 'computer:use', 'space'),
  ('member', 'tool:use', 'space'),
  ('member', 'tool:execute', 'space'),
  ('member', 'tool:approve', 'own'),
  ('member', 'approval:decide', 'own'),
  ('guest', 'space:read', 'space'),
  ('guest', 'connection:use', 'space'),
  ('guest', 'computer:use', 'space'),
  ('guest', 'tool:use', 'space'),
  ('guest', 'tool:execute', 'space')
) AS v("roleKey", "permissionKey", "scope")
WHERE r."key" = v."roleKey" AND r."kind" = 'system'
ON CONFLICT DO NOTHING;

INSERT INTO "authorization_policy_states"("organizationId", "version", "updatedAt")
SELECT "id", 1, CURRENT_TIMESTAMP FROM "organization"
ON CONFLICT ("organizationId") DO NOTHING;

ALTER TABLE "authorization_permissions" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_permissions' AND policyname = 'authorization_permissions_system') THEN
    CREATE POLICY authorization_permissions_system ON "authorization_permissions"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_roles" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_roles' AND policyname = 'authorization_roles_system') THEN
    CREATE POLICY authorization_roles_system ON "authorization_roles"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_role_permissions" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_role_permissions' AND policyname = 'authorization_role_permissions_system') THEN
    CREATE POLICY authorization_role_permissions_system ON "authorization_role_permissions"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_departments" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_departments' AND policyname = 'authorization_departments_system') THEN
    CREATE POLICY authorization_departments_system ON "authorization_departments"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_member_roles" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_member_roles' AND policyname = 'authorization_member_roles_system') THEN
    CREATE POLICY authorization_member_roles_system ON "authorization_member_roles"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_member_departments" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_member_departments' AND policyname = 'authorization_member_departments_system') THEN
    CREATE POLICY authorization_member_departments_system ON "authorization_member_departments"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

ALTER TABLE "authorization_policy_states" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'authorization_policy_states' AND policyname = 'authorization_policy_states_system') THEN
    CREATE POLICY authorization_policy_states_system ON "authorization_policy_states"
    USING ((SELECT app_rls_bypass()));
  END IF;
END $$;

-- Every authorization-affecting write invalidates the organization's policy version in the same
-- transaction. The definer runs as the migration owner because the runtime role has no policy-state
-- access until tenant policies are enabled.
CREATE OR REPLACE FUNCTION public.ella_bump_authorization_policy_version() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target_organization_id text;
BEGIN
  IF TG_TABLE_NAME = 'authorization_role_permissions' THEN
    SELECT role."organizationId" INTO target_organization_id
    FROM public."authorization_roles" AS role
    WHERE role."id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."roleId" ELSE NEW."roleId" END;
  ELSE
    target_organization_id = CASE
      WHEN TG_OP = 'DELETE' THEN OLD."organizationId"
      ELSE NEW."organizationId"
    END;
  END IF;

  IF target_organization_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public."organization" WHERE "id" = target_organization_id
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public."authorization_policy_states" AS state ("organizationId", "version", "updatedAt")
  VALUES (target_organization_id, 1, CURRENT_TIMESTAMP)
  ON CONFLICT ("organizationId") DO UPDATE
    SET "version" = state."version" + 1, "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.ella_bump_authorization_policy_version() FROM PUBLIC;

DROP TRIGGER IF EXISTS member_authorization_policy_version ON public."member";
CREATE TRIGGER member_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."member"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS space_member_authorization_policy_version ON public."space_members";
CREATE TRIGGER space_member_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."space_members"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS authorization_role_authorization_policy_version ON public."authorization_roles";
CREATE TRIGGER authorization_role_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."authorization_roles"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS authorization_role_permission_authorization_policy_version ON public."authorization_role_permissions";
CREATE TRIGGER authorization_role_permission_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."authorization_role_permissions"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS authorization_department_authorization_policy_version ON public."authorization_departments";
CREATE TRIGGER authorization_department_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."authorization_departments"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS authorization_member_role_authorization_policy_version ON public."authorization_member_roles";
CREATE TRIGGER authorization_member_role_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."authorization_member_roles"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
DROP TRIGGER IF EXISTS authorization_member_department_authorization_policy_version ON public."authorization_member_departments";
CREATE TRIGGER authorization_member_department_authorization_policy_version
  AFTER INSERT OR UPDATE OR DELETE ON public."authorization_member_departments"
  FOR EACH ROW EXECUTE FUNCTION public.ella_bump_authorization_policy_version();
