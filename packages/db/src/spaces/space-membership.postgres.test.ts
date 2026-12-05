import { afterAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("default Space membership trigger (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const userId = `trigger-user-${suffix}`;
  const organizationId = `trigger-organization-${suffix}`;
  const spaceId = `trigger-space-${suffix}`;
  let prisma: PrismaClient;
  let close: () => Promise<void>;

  afterAll(async () => {
    if (!prisma) return;
    const system = asSystem(prisma);
    await system.organization.deleteMany({ where: { id: organizationId } });
    await system.user.deleteMany({ where: { id: userId } });
    await close();
  });

  it("adds a new organization member to its default Space", async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    close = async () => {
      await db.prisma.$disconnect();
      await db.pool.end();
    };

    const createdAt = new Date();
    // Organizations, Spaces and their memberships are written by system work (signup, admin),
    // never by a request in one Space, so the fixture takes the system context too.
    const system = asSystem(prisma);
    await system.user.create({
      data: {
        id: userId,
        name: "Trigger Test User",
        email: `${userId}@ella.test`,
        emailVerified: false,
      },
    });
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Trigger Test Organization",
        slug: organizationId,
        createdAt,
      },
    });
    await system.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "General",
        isDefault: true,
        createdByUserId: userId,
      },
    });

    const memberId = `trigger-member-${suffix}`;
    await system.member.create({
      data: {
        id: memberId,
        organizationId,
        userId,
        role: "member",
        createdAt,
      },
    });

    const membership = await system.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId, userId } },
    });
    expect(membership).toMatchObject({
      id: `default-space-member:${memberId}`,
      spaceId,
      organizationId,
      userId,
      role: "member",
    });
  });
});
