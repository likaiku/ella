INSERT INTO "authorization_permissions"("key", "description") VALUES
  ('workflow:manage', 'Manage workflows'),
  ('workflow:run', 'Run workflows')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "authorization_role_permissions"("roleId", "permissionKey", "scope")
SELECT r."id", p."key", CASE WHEN r."key" = 'member' THEN 'own' ELSE 'space' END
FROM "authorization_roles" r
CROSS JOIN "authorization_permissions" p
WHERE r."kind" = 'system'
  AND r."key" IN ('owner', 'admin', 'member')
  AND p."key" IN ('workflow:manage', 'workflow:run')
ON CONFLICT DO NOTHING;
