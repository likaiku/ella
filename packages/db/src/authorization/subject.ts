import type { AuthorizationSubject } from "@ella/contracts";
import { AuthorizationPermissionSchema } from "@ella/contracts";
import { mergeAuthorizationPermissions, systemRoleFor, systemRolePermissions } from "@ella/core";

export interface AuthorizationIdentity {
  userId: string;
  organizationId: string;
  spaceId: string;
  organizationRole: string;
  spaceRole: string;
  memberId: string;
}

export interface AuthorizationRoleRow {
  id: string;
  organizationId: string;
  permissions: { permissionKey: string; scope: string }[];
}

export function buildAuthorizationSubject(input: {
  identity: AuthorizationIdentity;
  systemRole: { id: string; organizationId: string; key: string } | null;
  customRoles: AuthorizationRoleRow[];
  departments: { departmentId: string; organizationId: string }[];
  policyVersion: number;
}): AuthorizationSubject {
  const { identity } = input;
  const role = systemRoleFor(identity.organizationRole, identity.spaceRole);
  const systemRole =
    input.systemRole?.organizationId === identity.organizationId && input.systemRole.key === role
      ? input.systemRole
      : null;
  const customRoles = input.customRoles.filter(
    (candidate) => candidate.organizationId === identity.organizationId,
  );
  const permissions = systemRolePermissions(role);
  for (const customRole of customRoles) {
    for (const permission of customRole.permissions) {
      const parsed = AuthorizationPermissionSchema.safeParse({
        key: permission.permissionKey,
        scope: permission.scope,
      });
      if (parsed.success) permissions.push(parsed.data);
    }
  }
  return {
    userId: identity.userId,
    organizationId: identity.organizationId,
    spaceId: identity.spaceId,
    organizationRole: identity.organizationRole,
    spaceRole: identity.spaceRole,
    roleIds: [
      systemRole?.id ?? `system:${role}`,
      ...customRoles.map((customRole) => customRole.id),
    ],
    departmentIds: input.departments
      .filter((department) => department.organizationId === identity.organizationId)
      .map((department) => department.departmentId),
    permissions: mergeAuthorizationPermissions(permissions),
    policyVersion: input.policyVersion > 0 ? input.policyVersion : 1,
  };
}
