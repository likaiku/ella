import { systemRolePermissions } from "@ella/core";
import type { PrismaClient } from "../database/client.js";

type AuthorizationSeedingDb = Pick<
  PrismaClient,
  "authorizationRole" | "authorizationRolePermission" | "authorizationPolicyState"
>;

const SYSTEM_ROLES = ["owner", "admin", "member", "guest"] as const;

export async function ensureOrganizationAuthorization(
  db: AuthorizationSeedingDb,
  organizationId: string,
): Promise<void> {
  const roles = SYSTEM_ROLES.map((key) => ({
    id: `system:${organizationId}:${key}`,
    organizationId,
    key,
    name: key[0]!.toUpperCase() + key.slice(1),
    kind: "system",
  }));
  await db.authorizationRole.createMany({ data: roles, skipDuplicates: true });
  await db.authorizationRolePermission.createMany({
    data: roles.flatMap((role) =>
      systemRolePermissions(role.key).map((permission) => ({
        roleId: role.id,
        permissionKey: permission.key,
        scope: permission.scope,
      })),
    ),
    skipDuplicates: true,
  });
  await db.authorizationPolicyState.upsert({
    where: { organizationId },
    create: { organizationId, version: 1 },
    update: {},
    select: { version: true },
  });
}
