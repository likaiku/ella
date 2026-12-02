import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { provisionRuntimeRole } from "../database/database-access.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const storedProfile = {
  schemaVersion: 1,
  businessDomain: "customer_support",
  role: "Support agent",
  objectives: ["Answer questions"],
  responsibilities: ["Read policy"],
  constraints: [],
  escalationRules: [],
  responsePolicy: {},
};

describePostgres("business profile schema (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  async function workspace(): Promise<{
    organizationId: string;
    spaceA: string;
    spaceB: string;
    userA: string;
    userB: string;
  }> {
    const organizationId = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const spaceA = randomUUID();
    const spaceB = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userA, userB);
    await system.user.create({
      data: {
        id: userA,
        name: "Profile A",
        email: `${userA}@example.test`,
        emailVerified: true,
      },
    });
    await system.user.create({
      data: {
        id: userB,
        name: "Profile B",
        email: `${userB}@example.test`,
        emailVerified: true,
      },
    });
    await system.organization.create({
      data: { id: organizationId, name: "Profiles", slug: organizationId, createdAt: new Date() },
    });
    for (const [userId, spaceId] of [
      [userA, spaceA],
      [userB, spaceB],
    ] as const) {
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId,
          userId,
          role: "owner",
          createdAt: new Date(),
        },
      });
      await system.space.create({
        data: {
          id: spaceId,
          organizationId,
          name: spaceId,
          isDefault: userId === userA,
          createdByUserId: userId,
        },
      });
      await system.spaceMember.create({
        data: {
          id: randomUUID(),
          spaceId,
          organizationId,
          userId,
          role: "owner",
          createdAt: new Date(),
        },
      });
    }
    return { organizationId, spaceA, spaceB, userA, userB };
  }

  async function seedBot(spaceId: string, userId: string) {
    return system.bot.create({
      data: {
        id: randomUUID(),
        spaceId,
        userId,
        name: "Agent",
        color: "blue",
      },
    });
  }

  async function seedProfile(spaceId: string, userId: string, botId: string) {
    const profileId = randomUUID();
    const versionId = randomUUID();
    await system.businessProfile.create({
      data: {
        id: profileId,
        spaceId,
        botId,
      },
    });
    await system.businessProfileVersion.create({
      data: {
        id: versionId,
        spaceId,
        profileId,
        versionNumber: 1,
        schemaVersion: 1,
        profile: storedProfile,
        digest: "sha256:test",
        status: "DRAFT",
        createdByUserId: userId,
      },
    });
    return { profileId, versionId };
  }

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    await provisionRuntimeRole(migrationUrl!, runtimeUrl!);
    app = createDb(runtimeUrl!, { poolMax: 4 });
    system = asSystem(owner.prisma);
  });

  afterAll(async () => {
    if (!owner) return;
    await system.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await system.user.deleteMany({ where: { id: { in: userIds } } });
    await owner.prisma.$disconnect();
    await owner.pool.end();
    await app.prisma.$disconnect();
    await app.pool.end();
  });

  it("rejects version content updates but allows status changes", async () => {
    const { spaceA, userA } = await workspace();
    const bot = await seedBot(spaceA, userA);
    const { versionId } = await seedProfile(spaceA, userA, bot.id);

    await expect(
      owner.prisma.$executeRaw`
        UPDATE "business_profile_versions"
        SET "digest" = 'sha256:tampered'
        WHERE "id" = ${versionId}`,
    ).rejects.toMatchObject({ message: /immutable/i });

    await owner.prisma.$executeRaw`
      UPDATE "business_profile_versions"
      SET "status" = 'PUBLISHED'
      WHERE "id" = ${versionId}`;

    const row = await system.businessProfileVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(row.status).toBe("PUBLISHED");
    expect(row.digest).toBe("sha256:test");
  });

  it("blocks cross-space attach via composite foreign keys", async () => {
    const { spaceA, spaceB, userA, userB } = await workspace();
    const botA = await seedBot(spaceA, userA);
    const botB = await seedBot(spaceB, userB);
    const { profileId: profileA } = await seedProfile(spaceA, userA, botA.id);

    await expect(
      system.businessProfileVersion.create({
        data: {
          id: randomUUID(),
          spaceId: spaceB,
          profileId: profileA,
          versionNumber: 2,
          schemaVersion: 1,
          profile: storedProfile,
          digest: "sha256:cross",
          status: "DRAFT",
          createdByUserId: userB,
        },
      }),
    ).rejects.toMatchObject({ message: /foreign key/i });

    const hidden = await runAsTenant({ spaceId: spaceB, userId: userB }, () =>
      app.prisma.businessProfile.findMany({ where: { id: profileA } }),
    );
    expect(hidden).toEqual([]);

    await expect(
      system.businessProfile.create({
        data: {
          id: randomUUID(),
          spaceId: spaceB,
          botId: botA.id,
        },
      }),
    ).rejects.toMatchObject({ message: /foreign key/i });

    await expect(
      system.businessProfile.create({
        data: {
          id: randomUUID(),
          spaceId: spaceA,
          botId: botB.id,
        },
      }),
    ).rejects.toMatchObject({ message: /foreign key/i });
  });

  it("rejects a second profile for the same bot", async () => {
    const { spaceA, userA } = await workspace();
    const bot = await seedBot(spaceA, userA);
    await seedProfile(spaceA, userA, bot.id);

    await expect(
      system.businessProfile.create({
        data: {
          id: randomUUID(),
          spaceId: spaceA,
          botId: bot.id,
        },
      }),
    ).rejects.toMatchObject({ message: /unique|duplicate/i });
  });
});
