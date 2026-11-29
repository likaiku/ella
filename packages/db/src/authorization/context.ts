import type { AuthorizationSubject } from "@ella/contracts";
import { systemRoleFor } from "@ella/core";
import type { PrismaClient } from "../database/client.js";
import { buildAuthorizationSubject } from "./subject.js";

type AuthorizationDb = Pick<
  PrismaClient,
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

export interface AuthorizationWorkspaceInput {
  userId: string;
  workspaceId: string;
  organizationId: string;
}

export async function resolveAuthorizationContext(
  db: AuthorizationDb,
  input: AuthorizationWorkspaceInput,
): Promise<AuthorizationSubject | null> {
  const [member, membership] = await Promise.all([
    db.member.findUnique({
      where: {
        organizationId_userId: { organizationId: input.organizationId, userId: input.userId },
      },
      select: { id: true, role: true },
    }),
    db.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: input.workspaceId, userId: input.userId } },
      select: { id: true, role: true, organizationId: true },
    }),
  ]);
  if (!member || !membership || membership.organizationId !== input.organizationId) return null;

  const systemRoleKey = systemRoleFor(member.role, membership.role);
  const [systemRole, customRoles, departments, policyState] = await Promise.all([
    db.authorizationRole.findUnique({
      where: { organizationId_key: { organizationId: input.organizationId, key: systemRoleKey } },
      select: { id: true, organizationId: true, key: true },
    }),
    db.authorizationRole.findMany({
      where: {
        organizationId: input.organizationId,
        kind: "custom",
        members: { some: { memberId: member.id } },
      },
      select: {
        id: true,
        organizationId: true,
        permissions: { select: { permissionKey: true, scope: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    db.authorizationMemberDepartment.findMany({
      where: { memberId: member.id, organizationId: input.organizationId },
      select: { departmentId: true, organizationId: true },
      orderBy: { createdAt: "asc" },
    }),
    db.authorizationPolicyState.findUnique({
      where: { organizationId: input.organizationId },
      select: { version: true },
    }),
  ]);

  return buildAuthorizationSubject({
    identity: {
      userId: input.userId,
      organizationId: input.organizationId,
      spaceId: input.workspaceId,
      organizationRole: member.role,
      spaceRole: membership.role,
      memberId: member.id,
    },
    systemRole,
    customRoles,
    departments,
    policyVersion: policyState?.version ?? 1,
  });
}
