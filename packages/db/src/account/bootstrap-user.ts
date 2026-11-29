import { randomBytes } from "node:crypto";
import { ensureOrganizationAuthorization } from "../authorization/seeding.js";
import type { PrismaClient } from "../database/client.js";
import { isUniqueViolation } from "../database/prisma-errors.js";

type OrganizationClient = Pick<
  PrismaClient,
  | "organization"
  | "member"
  | "space"
  | "spaceMember"
  | "memoryDocument"
  | "notificationPreference"
  | "authorizationRole"
  | "authorizationRolePermission"
  | "authorizationPolicyState"
>;

function newId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * An organization owned by `userId`, with a default Space of the same id and name. Each step
 * joins an existing row instead of failing, so a concurrent call with the same slug converges.
 * Returns the organization's id, which is also its default Space's.
 */
export async function createOrganizationWithDefaultSpace(
  prisma: OrganizationClient,
  input: {
    userId: string;
    orgId: string;
    name: string;
    slug: string;
    kind: "personal" | "enterprise";
  },
): Promise<string> {
  const { userId, name, slug, kind } = input;
  let orgId = input.orgId;
  try {
    await prisma.organization.create({
      data: { id: orgId, name, slug, kind, createdAt: new Date() },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // The slug identifies the row, so a collision is this user's concurrent bootstrap.
    orgId = (await prisma.organization.findUniqueOrThrow({ where: { slug } })).id;
  }
  await ensureOrganizationAuthorization(prisma, orgId);
  // Before the Space, so the trigger joining members to the default Space finds none and the
  // SpaceMember below cannot collide, which would abort a caller's transaction.
  await prisma.member
    .create({
      data: { id: newId(), organizationId: orgId, userId, role: "owner", createdAt: new Date() },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  await prisma.space
    .create({
      data: {
        id: orgId,
        organizationId: orgId,
        name,
        isDefault: true,
        createdByUserId: userId,
        createdAt: new Date(),
      },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  await prisma.spaceMember
    .create({
      data: {
        id: newId(),
        spaceId: orgId,
        organizationId: orgId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  const hasMemory = await prisma.memoryDocument.findFirst({
    where: { spaceId: orgId, userId, scope: "user", path: "MEMORY.md" },
  });
  if (!hasMemory) {
    await prisma.memoryDocument
      .create({
        data: {
          spaceId: orgId,
          userId,
          scope: "user",
          path: "MEMORY.md",
          content: "# Space memory\n\nPreferences and context kept within this space live here.\n",
        },
      })
      .catch((error: unknown) => {
        if (!isUniqueViolation(error)) throw error;
      });
  }
  await prisma.notificationPreference
    .create({ data: { spaceId: orgId, userId } })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  return orgId;
}

/** Provision a personal workspace. Signup never grants deployment administration. */
export async function bootstrapUserSpace(
  prisma: PrismaClient,
  user: { id: string },
): Promise<{ spaceId: string }> {
  // The slug carries the whole user id, so a collision can only be this user's own concurrent
  // bootstrap, never another user whose id shares the prefix.
  const spaceId = await createOrganizationWithDefaultSpace(prisma, {
    userId: user.id,
    orgId: newId(),
    name: "Personal",
    slug: `user-${user.id}`,
    kind: "personal",
  });
  // A joined row is still checked: the workspace this user opens must be one they own.
  const owned = await prisma.member.findFirst({
    where: { organizationId: spaceId, userId: user.id, role: { contains: "owner" } },
    select: { id: true },
  });
  if (!owned) throw new Error(`Personal workspace ${spaceId} is not owned by its user`);
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: { id: "default" },
    update: {},
  });
  return { spaceId };
}
