-- V8 Task 7: conversation hand-over permissions (D-002).
-- Additive: the previous release never reads these catalog rows or grants.
INSERT INTO "authorization_permissions"("key", "description") VALUES
  ('conversation:read', 'Read external conversations'),
  ('conversation:takeover', 'Take over an external conversation'),
  ('conversation:transfer', 'Transfer an external conversation to a teammate'),
  ('conversation:release', 'Release an external conversation back to its agent'),
  ('conversation:manage', 'Manage the hand-over state of any external conversation')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "authorization_role_permissions"("roleId", "permissionKey", "scope")
SELECT r."id", v."permissionKey", v."scope"
FROM "authorization_roles" r
CROSS JOIN (VALUES
  ('owner', 'conversation:read', 'space'),
  ('owner', 'conversation:takeover', 'space'),
  ('owner', 'conversation:transfer', 'space'),
  ('owner', 'conversation:release', 'space'),
  ('owner', 'conversation:manage', 'space'),
  ('admin', 'conversation:read', 'space'),
  ('admin', 'conversation:takeover', 'space'),
  ('admin', 'conversation:transfer', 'space'),
  ('admin', 'conversation:release', 'space'),
  ('admin', 'conversation:manage', 'space'),
  ('member', 'conversation:read', 'space'),
  ('member', 'conversation:takeover', 'space'),
  ('member', 'conversation:release', 'space')
) AS v("role", "permissionKey", "scope")
WHERE r."key" = v."role" AND r."kind" = 'system'
ON CONFLICT DO NOTHING;
