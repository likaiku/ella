import type { AuthorizationPermission } from "@ella/contracts";

export type SystemAuthorizationRole = "owner" | "admin" | "member" | "guest";

const ADMIN_PERMISSIONS: AuthorizationPermission[] = [
  { key: "organization:read", scope: "organization" },
  { key: "organization:manage", scope: "organization" },
  { key: "organization:members:manage", scope: "organization" },
  { key: "space:read", scope: "space" },
  { key: "space:manage", scope: "space" },
  { key: "space:members:manage", scope: "space" },
  { key: "bot:create", scope: "space" },
  { key: "bot:manage", scope: "space" },
  { key: "bot:delete", scope: "space" },
  { key: "bot:run", scope: "space" },
  { key: "bot:draft:read", scope: "space" },
  { key: "bot:draft:write", scope: "space" },
  { key: "bot:revision:read", scope: "space" },
  { key: "bot:publish", scope: "space" },
  { key: "bot:rollback", scope: "space" },
  { key: "routine:manage", scope: "space" },
  { key: "routine:run", scope: "space" },
  { key: "workflow:manage", scope: "space" },
  { key: "workflow:run", scope: "space" },
  { key: "connection:manage", scope: "space" },
  { key: "connection:use", scope: "space" },
  { key: "conversation:read", scope: "space" },
  { key: "conversation:takeover", scope: "space" },
  { key: "conversation:transfer", scope: "space" },
  { key: "conversation:release", scope: "space" },
  { key: "conversation:manage", scope: "space" },
  { key: "computer:manage", scope: "space" },
  { key: "computer:use", scope: "space" },
  { key: "tool:use", scope: "space" },
  { key: "tool:execute", scope: "space" },
  { key: "tool:approve", scope: "space" },
  { key: "approval:decide", scope: "space" },
  { key: "audit:read", scope: "organization" },
  { key: "integration:read", scope: "organization" },
  { key: "integration:discover", scope: "organization" },
  { key: "integration:use", scope: "organization" },
  { key: "integration:manage", scope: "organization" },
  { key: "integration:share", scope: "organization" },
  { key: "integration:rotate", scope: "organization" },
  { key: "integration:revoke", scope: "organization" },
  { key: "integration_tool:discover", scope: "space" },
  { key: "integration_tool:execute", scope: "space" },
  { key: "integration_tool:execute_write", scope: "space" },
  { key: "integration_tool:execute_external_send", scope: "space" },
  { key: "integration_tool:execute_destructive", scope: "space" },
];

const MEMBER_PERMISSIONS: AuthorizationPermission[] = [
  { key: "organization:read", scope: "organization" },
  { key: "space:read", scope: "space" },
  { key: "bot:create", scope: "space" },
  { key: "bot:manage", scope: "own" },
  { key: "bot:delete", scope: "own" },
  { key: "bot:run", scope: "own" },
  { key: "bot:draft:read", scope: "own" },
  { key: "bot:draft:write", scope: "own" },
  { key: "bot:revision:read", scope: "own" },
  { key: "bot:publish", scope: "own" },
  { key: "bot:rollback", scope: "own" },
  { key: "routine:manage", scope: "own" },
  { key: "routine:run", scope: "own" },
  { key: "workflow:manage", scope: "own" },
  { key: "workflow:run", scope: "own" },
  { key: "connection:manage", scope: "own" },
  { key: "connection:use", scope: "space" },
  { key: "conversation:read", scope: "space" },
  { key: "conversation:takeover", scope: "space" },
  { key: "conversation:release", scope: "space" },
  { key: "computer:use", scope: "space" },
  { key: "tool:use", scope: "space" },
  { key: "tool:execute", scope: "space" },
  { key: "tool:approve", scope: "own" },
  { key: "approval:decide", scope: "own" },
  { key: "integration:read", scope: "organization" },
  { key: "integration:discover", scope: "organization" },
  { key: "integration:use", scope: "organization" },
  { key: "integration_tool:discover", scope: "space" },
  { key: "integration_tool:execute", scope: "space" },
];

const GUEST_PERMISSIONS: AuthorizationPermission[] = [
  { key: "space:read", scope: "space" },
  { key: "connection:use", scope: "space" },
  { key: "computer:use", scope: "space" },
  { key: "tool:use", scope: "space" },
  { key: "tool:execute", scope: "space" },
];

const SYSTEM_ROLE_PERMISSIONS: Record<SystemAuthorizationRole, AuthorizationPermission[]> = {
  owner: [...ADMIN_PERMISSIONS, { key: "organization:delete", scope: "organization" }],
  admin: ADMIN_PERMISSIONS,
  member: MEMBER_PERMISSIONS,
  guest: GUEST_PERMISSIONS,
};

export function systemRoleFor(
  organizationRole: string,
  spaceRole: string,
): SystemAuthorizationRole {
  if (organizationRole === "owner" || organizationRole === "admin") return organizationRole;
  return spaceRole === "guest" ? "guest" : "member";
}

export function systemRolePermissions(role: SystemAuthorizationRole): AuthorizationPermission[] {
  return [...SYSTEM_ROLE_PERMISSIONS[role]];
}
