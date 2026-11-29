import type { PrismaClient } from "@ella/db";

/** The directory's connection id, also its provisioning domain. */
export const DIRECTORY_CONNECTION_ID = "directory";

/**
 * The role key a directory group stands for: its name lowercased, with runs of characters a role
 * key cannot hold turned into single dashes. "Data Science" and "Data.Science" both mean
 * `data-science`, the key an administrator gives the custom role the group grants.
 */
export function directoryRoleKey(groupName: string): string {
  return groupName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

type DirectoryRoleClient = Pick<
  PrismaClient,
  | "$transaction"
  | "authorizationMemberRole"
  | "authorizationPolicyState"
  | "authorizationRole"
  | "member"
  | "scimGroup"
>;

/**
 * Gives a directory user the custom roles their groups name, in every organization they belong
 * to, and takes away the ones their groups no longer name. A group owns the role key it names:
 * roles an administrator assigned by hand under another key are left alone, so a sync never
 * widens or narrows access beyond the groups the directory sent.
 *
 * The SCIM plugin runs this after it has stored the group grants, outside its own transaction,
 * so it runs its own transaction and repeats safely when the provider retries the request.
 */
export async function applyDirectoryGroupRoles(
  prisma: DirectoryRoleClient,
  input: {
    userId: string;
    provisioningDomainId: string;
    connectionId: string;
    /** The role keys the user's groups name right now. */
    roleKeys: readonly string[];
  },
): Promise<void> {
  const memberships = await prisma.member.findMany({
    where: { userId: input.userId },
    select: { id: true, organizationId: true },
  });
  if (memberships.length === 0) return;
  const groups = await prisma.scimGroup.findMany({
    where: {
      connectionId: input.connectionId,
      provisioningDomainId: input.provisioningDomainId,
    },
    select: { displayName: true },
  });
  const managedKeys = new Set(groups.map((group) => directoryRoleKey(group.displayName)));
  const desiredKeys = new Set(input.roleKeys);
  const organizationIds = [...new Set(memberships.map((member) => member.organizationId))];
  const rolesByOrganization = new Map<string, Array<{ id: string; key: string }>>();
  if (managedKeys.size > 0 || desiredKeys.size > 0) {
    const roles = await prisma.authorizationRole.findMany({
      where: {
        organizationId: { in: organizationIds },
        kind: "custom",
        key: { in: [...new Set([...managedKeys, ...desiredKeys])] },
      },
      select: { id: true, key: true, organizationId: true },
    });
    for (const role of roles) {
      const list = rolesByOrganization.get(role.organizationId) ?? [];
      list.push({ id: role.id, key: role.key });
      rolesByOrganization.set(role.organizationId, list);
    }
  }
  const memberIds = memberships.map((member) => member.id);
  const held =
    memberIds.length > 0
      ? await prisma.authorizationMemberRole.findMany({
          where: { memberId: { in: memberIds } },
          select: { memberId: true, roleId: true },
        })
      : [];
  const heldKey = new Set(held.map((row) => `${row.memberId}:${row.roleId}`));
  const grants: Array<{ memberId: string; roleId: string; organizationId: string }> = [];
  const revoked: Array<{ memberId: string; roleId: string }> = [];
  for (const member of memberships) {
    for (const role of rolesByOrganization.get(member.organizationId) ?? []) {
      const wanted = desiredKeys.has(role.key);
      const isHeld = heldKey.has(`${member.id}:${role.id}`);
      if (wanted && !isHeld)
        grants.push({
          memberId: member.id,
          roleId: role.id,
          organizationId: member.organizationId,
        });
      // Only a key a group names is the directory's to take away.
      if (!wanted && isHeld && managedKeys.has(role.key))
        revoked.push({ memberId: member.id, roleId: role.id });
    }
  }
  if (grants.length === 0 && revoked.length === 0) return;
  const touched = new Set<string>();
  for (const grant of grants) touched.add(grant.organizationId);
  const membershipById = new Map(memberships.map((member) => [member.id, member]));
  for (const revoke of revoked) {
    const organizationId = membershipById.get(revoke.memberId)?.organizationId;
    if (organizationId) touched.add(organizationId);
  }
  await prisma.$transaction(async (tx) => {
    if (grants.length > 0)
      await tx.authorizationMemberRole.createMany({ data: grants, skipDuplicates: true });
    if (revoked.length > 0)
      await tx.authorizationMemberRole.deleteMany({
        where: {
          OR: revoked.map((row) => ({ memberId: row.memberId, roleId: row.roleId })),
        },
      });
    for (const organizationId of touched)
      await tx.authorizationPolicyState.upsert({
        where: { organizationId },
        create: { organizationId, version: 2 },
        update: { version: { increment: 1 } },
        select: { version: true },
      });
  });
}

/** The custom roles a group can grant, by key, for the SCIM plugin's role check. */
export async function directoryRoleExists(
  prisma: Pick<PrismaClient, "authorizationRole">,
  roleKey: string,
): Promise<boolean> {
  if (!roleKey) return false;
  const role = await prisma.authorizationRole.findFirst({
    where: { key: roleKey, kind: "custom" },
    select: { id: true },
  });
  return Boolean(role);
}
