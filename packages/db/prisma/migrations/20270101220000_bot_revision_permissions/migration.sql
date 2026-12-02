-- Additive: the previous release never reads these permission catalog rows or grants.
INSERT INTO "authorization_permissions"("key", "description") VALUES
  ('bot:draft:read', 'Read bot drafts'),
  ('bot:draft:write', 'Edit and reset bot drafts'),
  ('bot:revision:read', 'Read bot revisions'),
  ('bot:publish', 'Publish bot revisions'),
  ('bot:rollback', 'Roll back bot revisions')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "authorization_role_permissions"("roleId", "permissionKey", "scope")
SELECT r."id", v."permissionKey", v."scope"
FROM "authorization_roles" r
CROSS JOIN (VALUES
  ('owner', 'bot:draft:read', 'space'),
  ('owner', 'bot:draft:write', 'space'),
  ('owner', 'bot:revision:read', 'space'),
  ('owner', 'bot:publish', 'space'),
  ('owner', 'bot:rollback', 'space'),
  ('admin', 'bot:draft:read', 'space'),
  ('admin', 'bot:draft:write', 'space'),
  ('admin', 'bot:revision:read', 'space'),
  ('admin', 'bot:publish', 'space'),
  ('admin', 'bot:rollback', 'space'),
  ('member', 'bot:draft:read', 'own'),
  ('member', 'bot:draft:write', 'own'),
  ('member', 'bot:revision:read', 'own'),
  ('member', 'bot:publish', 'own'),
  ('member', 'bot:rollback', 'own')
) AS v("role", "permissionKey", "scope")
WHERE r."key" = v."role" AND r."kind" = 'system'
ON CONFLICT DO NOTHING;
