import { randomBytes, randomUUID } from "node:crypto";
import { asSystem, bootstrapUserSpace, createDb } from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { resolveAuthorizationContext } from "./context.js";
import { bumpAuthorizationPolicyVersion } from "./policy-version.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("authorization context (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(3).toString("hex")}`;
  const users: string[] = [];
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let close: () => Promise<void>;

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = asSystem(db.prisma);
    close = async () => {
      await db.prisma.$disconnect();
      await db.pool.end();
    };
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.deleteMany({
      where: { members: { some: { userId: { in: users } } } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await close();
  });

  async function signup() {
    const userId = `authz-${randomUUID()}-${suffix}`;
    users.push(userId);
    await prisma.user.create({
      data: { id: userId, name: userId, email: `${userId}@ella.test`, emailVerified: false },
    });
    const { spaceId } = await bootstrapUserSpace(prisma, { id: userId });
    const space = await prisma.space.findUniqueOrThrow({ where: { id: spaceId } });
    const member = await prisma.member.findUniqueOrThrow({
      where: { organizationId_userId: { organizationId: space.organizationId, userId } },
    });
    const membership = await prisma.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
    });
    return {
      userId,
      spaceId,
      organizationId: space.organizationId,
      memberId: member.id,
      membershipId: membership.id,
    };
  }

  it("resolves system permissions and the current policy version", async () => {
    const actor = await signup();
    await prisma.authorizationPolicyState.upsert({
      where: { organizationId: actor.organizationId },
      create: { organizationId: actor.organizationId, version: 3 },
      update: { version: 3 },
    });
    const subject = await resolveAuthorizationContext(prisma, {
      userId: actor.userId,
      workspaceId: actor.spaceId,
      organizationId: actor.organizationId,
    });

    expect(subject).toMatchObject({
      userId: actor.userId,
      organizationId: actor.organizationId,
      spaceId: actor.spaceId,
      policyVersion: 3,
    });
    expect(subject?.permissions).toContainEqual({
      key: "organization:delete",
      scope: "organization",
    });
  });

  it("adds a custom role without letting it change the system ceiling", async () => {
    const actor = await signup();
    const role = await prisma.authorizationRole.create({
      data: {
        organizationId: actor.organizationId,
        key: "support",
        name: "Support",
        kind: "custom",
        permissions: {
          create: { permissionKey: "bot:manage", scope: "space" },
        },
      },
    });
    await prisma.authorizationMemberRole.create({
      data: { memberId: actor.memberId, roleId: role.id, organizationId: actor.organizationId },
    });
    const subject = await resolveAuthorizationContext(prisma, {
      userId: actor.userId,
      workspaceId: actor.spaceId,
      organizationId: actor.organizationId,
    });

    expect(subject?.roleIds).toContain(role.id);
    expect(subject?.permissions).toContainEqual({ key: "bot:manage", scope: "space" });
  });

  it("bumps the policy version in the same transaction as a membership change", async () => {
    const actor = await signup();
    const before = await prisma.authorizationPolicyState.findUniqueOrThrow({
      where: { organizationId: actor.organizationId },
      select: { version: true },
    });
    await prisma.member.update({
      where: { id: actor.memberId },
      data: { role: "admin" },
    });
    const after = await prisma.authorizationPolicyState.findUniqueOrThrow({
      where: { organizationId: actor.organizationId },
      select: { version: true },
    });

    expect(after.version).toBe(before.version + 1);
  });

  it("increments the policy version and refuses a departed Space member", async () => {
    const actor = await signup();
    await bumpAuthorizationPolicyVersion(prisma, actor.organizationId);
    await prisma.authorizationPolicyState.upsert({
      where: { organizationId: actor.organizationId },
      create: { organizationId: actor.organizationId, version: 1 },
      update: { version: 1 },
    });
    await bumpAuthorizationPolicyVersion(prisma, actor.organizationId);
    const input = {
      userId: actor.userId,
      workspaceId: actor.spaceId,
      organizationId: actor.organizationId,
    };
    expect((await resolveAuthorizationContext(prisma, input))?.policyVersion).toBe(2);

    await prisma.spaceMember.delete({ where: { id: actor.membershipId } });
    expect(await resolveAuthorizationContext(prisma, input)).toBeNull();
  });
});
