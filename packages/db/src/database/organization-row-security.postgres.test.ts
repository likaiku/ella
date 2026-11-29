import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setSpaceSettingOverride } from "../spaces/space-settings.js";
import type { PrismaClient } from "./client.js";
import { createDb } from "./client.js";
import { drainUnscopedDatabaseAccess, runAsSystem, runAsTenant } from "./row-security.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type OrganizationFixture = {
  organizationId: string;
  spaceId: string;
  managedSpaceId: string;
  roleId: string;
  departmentId: string;
  invitationId: string;
  members: Record<"owner" | "admin" | "member" | "guest", { userId: string; memberId: string }>;
};

const roles = ["owner", "admin", "member", "guest"] as const;

describePostgres("organization authorization row-level security (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;
  let db: PrismaClient;
  const fixtures: OrganizationFixture[] = [];

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    app = createDb(runtimeUrl!, { poolMax: 4 });
    db = app.prisma;
    for (const name of ["a", "b"]) {
      const organizationId = `rls-auth-org-${name}-${suffix}`;
      const spaceId = `rls-auth-space-${name}-${suffix}`;
      const managedSpaceId = `rls-auth-managed-space-${name}-${suffix}`;
      const roleId = `rls-auth-role-${name}-${suffix}`;
      const departmentId = `rls-auth-dept-${name}-${suffix}`;
      const invitationId = `rls-auth-invite-${name}-${suffix}`;
      const members = Object.fromEntries(
        roles.map((role) => {
          const userId = `rls-auth-${role}-${name}-${suffix}`;
          return [role, { userId, memberId: `${userId}-member` }];
        }),
      ) as OrganizationFixture["members"];
      const o = owner.prisma;
      await o.organization.create({
        data: { id: organizationId, name, slug: organizationId, createdAt: new Date() },
      });
      await o.user.createMany({
        data: roles.map((role) => ({
          id: members[role].userId,
          name: `${name}-${role}`,
          email: `${members[role].userId}@ella.test`,
          emailVerified: true,
        })),
      });
      await o.space.create({ data: { id: spaceId, organizationId, name } });
      await o.space.create({
        data: { id: managedSpaceId, organizationId, name: `Managed ${name}` },
      });
      await o.member.createMany({
        data: roles.map((role) => ({
          id: members[role].memberId,
          organizationId,
          userId: members[role].userId,
          role,
          createdAt: new Date(),
        })),
      });
      await o.spaceMember.createMany({
        data: [
          ...roles.map((role) => ({
            id: `${members[role].userId}-space-member`,
            organizationId,
            spaceId,
            userId: members[role].userId,
            role: role === "owner" ? "owner" : "member",
            createdAt: new Date(),
          })),
          {
            id: `${members.owner.userId}-managed-space-member`,
            organizationId,
            spaceId: managedSpaceId,
            userId: members.owner.userId,
            role: "owner",
            createdAt: new Date(),
          },
        ],
      });
      await o.authorizationRole.create({
        data: {
          id: roleId,
          organizationId,
          key: `support-${name}`,
          name: `Support ${name}`,
          kind: "custom",
        },
      });
      await o.authorizationDepartment.create({
        data: { id: departmentId, organizationId, name: `Operations ${name}` },
      });
      await o.authorizationMemberRole.create({
        data: {
          memberId: members.member.memberId,
          roleId,
          organizationId,
        },
      });
      await o.authorizationMemberDepartment.create({
        data: {
          memberId: members.member.memberId,
          departmentId,
          organizationId,
        },
      });
      await o.invitation.create({
        data: {
          id: invitationId,
          organizationId,
          email: `invite-${name}-${suffix}@ella.test`,
          status: "pending",
          expiresAt: new Date(Date.now() + 60_000),
          inviterId: members.owner.userId,
        },
      });
      fixtures.push({
        organizationId,
        spaceId,
        managedSpaceId,
        roleId,
        departmentId,
        invitationId,
        members,
      });
    }
    drainUnscopedDatabaseAccess();
  });

  afterAll(async () => {
    if (!owner) return;
    await owner.prisma.organization.deleteMany({
      where: { id: { in: fixtures.map((fixture) => fixture.organizationId) } },
    });
    await owner.prisma.user.deleteMany({
      where: {
        id: {
          in: fixtures.flatMap((fixture) => roles.map((role) => fixture.members[role].userId)),
        },
      },
    });
    drainUnscopedDatabaseAccess();
    for (const handle of [owner, app]) {
      await handle.prisma.$disconnect();
      await handle.pool.end();
    }
  });

  const actor = (fixture: OrganizationFixture, role: (typeof roles)[number]) => ({
    spaceId: fixture.spaceId,
    userId: fixture.members[role].userId,
  });

  it("returns no organization or authorization rows without a context", async () => {
    expect(await db.organization.count()).toBe(0);
    expect(await db.member.count()).toBe(0);
    expect(await db.space.count()).toBe(0);
    expect(await db.spaceMember.count()).toBe(0);
    expect(await db.invitation.count()).toBe(0);
    expect(await db.authorizationPermission.count()).toBe(0);
    expect(await db.authorizationRole.count()).toBe(0);
    expect(await db.authorizationRolePermission.count()).toBe(0);
    expect(await db.authorizationDepartment.count()).toBe(0);
    expect(await db.authorizationMemberRole.count()).toBe(0);
    expect(await db.authorizationMemberDepartment.count()).toBe(0);
    expect(await db.authorizationPolicyState.count()).toBe(0);
    await expect(
      db.authorizationRole.create({
        data: {
          organizationId: fixtures[0]!.organizationId,
          key: "unscoped",
          name: "Unscoped",
          kind: "custom",
        },
      }),
    ).rejects.toThrow(/row-level security|No record was found/);
    drainUnscopedDatabaseAccess();
  });

  it("lets a member read only the current organization and its authorization directory", async () => {
    const [a, b] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant(actor(a, "member"), async () => {
      expect(
        (await db.organization.findMany({ select: { id: true } })).map((row) => row.id),
      ).toEqual([a.organizationId]);
      expect((await db.space.findMany({ select: { id: true } })).map((row) => row.id)).toEqual([
        a.spaceId,
      ]);
      expect(
        (await db.member.findMany({ select: { organizationId: true } })).map(
          (row) => row.organizationId,
        ),
      ).toEqual([a.organizationId, a.organizationId, a.organizationId, a.organizationId]);
      expect(
        (await db.authorizationRole.findMany({ select: { id: true } })).map((row) => row.id),
      ).toEqual([a.roleId]);
      expect(
        (await db.authorizationDepartment.findMany({ select: { id: true } })).map((row) => row.id),
      ).toEqual([a.departmentId]);
      expect(
        (await db.authorizationMemberRole.findMany({ select: { roleId: true } })).map(
          (row) => row.roleId,
        ),
      ).toEqual([a.roleId]);
      expect(
        (await db.authorizationMemberDepartment.findMany({ select: { departmentId: true } })).map(
          (row) => row.departmentId,
        ),
      ).toEqual([a.departmentId]);
      expect(
        (await db.authorizationPolicyState.findMany({ select: { organizationId: true } })).map(
          (row) => row.organizationId,
        ),
      ).toEqual([a.organizationId]);
      expect(await db.authorizationPermission.count()).toBeGreaterThan(0);
      expect(await db.invitation.count()).toBe(0);
      expect(
        await db.authorizationRole.count({ where: { organizationId: b.organizationId } }),
      ).toBe(0);
    });
  });

  it("lets managers inspect every Space in their organization without widening member or tenant scope", async () => {
    const [a, b] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant(actor(a, "admin"), async () => {
      expect(
        (await db.space.findMany({ select: { id: true } })).map((row) => row.id).sort(),
      ).toEqual([a.spaceId, a.managedSpaceId].sort());
      expect(await db.spaceMember.count({ where: { spaceId: a.managedSpaceId } })).toBe(1);
      await expect(
        db.space.update({ where: { id: b.spaceId }, data: { name: "Cross organization" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.spaceMember.create({
          data: {
            id: `cross-space-member-${suffix}`,
            createdAt: new Date(0),
            organizationId: b.organizationId,
            spaceId: b.spaceId,
            userId: a.members.member.userId,
            role: "member",
          },
        }),
      ).rejects.toThrow(/row-level security|foreign key/);
    });
    await runAsTenant(actor(a, "member"), async () => {
      expect((await db.space.findMany({ select: { id: true } })).map((row) => row.id)).toEqual([
        a.spaceId,
      ]);
      expect(await db.spaceMember.count({ where: { spaceId: a.spaceId } })).toBe(roles.length);
      expect(await db.spaceMember.count({ where: { spaceId: a.managedSpaceId } })).toBe(0);
    });
    await runAsTenant({ spaceId: b.spaceId, userId: a.members.admin.userId }, async () => {
      expect(await db.space.count()).toBe(0);
      expect(await db.spaceMember.count()).toBe(0);
      expect(await db.organization.count()).toBe(0);
    });
  });

  it("locks an ordinary member's settings without granting them roster-wide writes", async () => {
    const [a] = fixtures as [OrganizationFixture, OrganizationFixture];
    const scope = actor(a, "member");
    await runAsTenant(scope, async () => {
      await expect(setSpaceSettingOverride(db, scope, "models", true)).resolves.toContain("models");
      await expect(setSpaceSettingOverride(db, scope, "models", false)).resolves.not.toContain(
        "models",
      );
      await expect(
        db.spaceMember.update({
          where: { spaceId_userId: { spaceId: a.spaceId, userId: scope.userId } },
          data: { role: "owner" },
        }),
      ).rejects.toThrow(/cannot modify their own membership/);
    });
    await expect(
      runAsTenant(scope, () =>
        db.spaceMember.update({
          where: { spaceId_userId: { spaceId: a.spaceId, userId: a.members.guest.userId } },
          data: { role: "owner" },
        }),
      ),
    ).rejects.toThrow(/row-level security|No record was found/);
  });

  it("passes the resolved policy version as diagnostic session context", async () => {
    const [a] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant({ ...actor(a, "member"), authorizationPolicyVersion: 7 }, async () => {
      const [row] = await db.$queryRaw<Array<{ version: string }>>`
        SELECT current_setting('app.authorization_policy_version', true) AS version
      `;
      expect(row?.version).toBe("7");
    });
  });

  it("rejects a forged Space context and every member write", async () => {
    const [a, b] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant({ spaceId: b.spaceId, userId: a.members.member.userId }, async () => {
      expect(await db.organization.count()).toBe(0);
      expect(await db.authorizationRole.count()).toBe(0);
      expect(await db.member.count()).toBe(0);
    });
    await runAsTenant(actor(a, "member"), async () => {
      await expect(
        db.organization.update({ where: { id: a.organizationId }, data: { name: "Changed" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.member.update({ where: { id: a.members.member.memberId }, data: { role: "admin" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.spaceMember.update({
          where: { id: `${a.members.member.userId}-space-member` },
          data: { role: "owner" },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.invitation.create({
          data: {
            id: `member-created-invitation-${suffix}`,
            organizationId: a.organizationId,
            email: "member-created@ella.test",
            status: "pending",
            expiresAt: new Date(Date.now() + 60_000),
            inviterId: a.members.member.userId,
          },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.authorizationRole.create({
          data: { organizationId: a.organizationId, key: "member", name: "Member", kind: "custom" },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.authorizationDepartment.create({
          data: { organizationId: a.organizationId, name: "Member department" },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.authorizationPolicyState.update({
          where: { organizationId: a.organizationId },
          data: { version: 999 },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
    });
  });

  it("lets an admin manage custom access but not organization ownership or built-in roles", async () => {
    const [a, b] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant(actor(a, "admin"), async () => {
      const initialPolicy = await db.authorizationPolicyState.findUniqueOrThrow({
        where: { organizationId: a.organizationId },
      });
      await expect(
        db.organization.update({ where: { id: a.organizationId }, data: { name: "Admin rename" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.member.update({ where: { id: a.members.owner.memberId }, data: { role: "member" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.authorizationRole.update({
          where: { id: `system:${a.organizationId}:admin` },
          data: { name: "Changed built-in role" },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      const role = await db.authorizationRole.create({
        data: {
          organizationId: a.organizationId,
          key: `audit-${suffix}`,
          name: "Audit",
          kind: "custom",
        },
      });
      expect(
        (
          await db.authorizationPolicyState.findUniqueOrThrow({
            where: { organizationId: a.organizationId },
          })
        ).version,
      ).toBe(initialPolicy.version + 1);
      await db.authorizationRolePermission.create({
        data: { roleId: role.id, permissionKey: "audit:read", scope: "organization" },
      });
      const department = await db.authorizationDepartment.create({
        data: { organizationId: a.organizationId, name: `Finance ${suffix}` },
      });
      await db.authorizationMemberRole.create({
        data: {
          memberId: a.members.guest.memberId,
          roleId: role.id,
          organizationId: a.organizationId,
        },
      });
      await db.authorizationMemberDepartment.create({
        data: {
          memberId: a.members.guest.memberId,
          departmentId: department.id,
          organizationId: a.organizationId,
        },
      });
      await expect(
        db.authorizationRole.create({
          data: {
            organizationId: b.organizationId,
            key: `cross-${suffix}`,
            name: "Cross organization",
            kind: "custom",
          },
        }),
      ).rejects.toThrow(/row-level security|No record was found/);
      await expect(
        db.authorizationMemberRole.create({
          data: {
            memberId: a.members.guest.memberId,
            roleId: b.roleId,
            organizationId: a.organizationId,
          },
        }),
      ).rejects.toThrow(/row-level security|foreign key/);
    });
  });

  it("allows self-departure without allowing self-promotion, and reserves organization writes for its owner", async () => {
    const [a, b] = fixtures as [OrganizationFixture, OrganizationFixture];
    await runAsTenant(actor(a, "owner"), async () => {
      await db.organization.update({ where: { id: a.organizationId }, data: { name: "Renamed" } });
      await expect(
        db.organization.update({ where: { id: b.organizationId }, data: { name: "Stolen" } }),
      ).rejects.toThrow(/row-level security|No record was found/);
    });
    const departing = `rls-auth-departing-${suffix}`;
    await owner.prisma.user.create({
      data: {
        id: departing,
        name: "Departing",
        email: `${departing}@ella.test`,
        emailVerified: true,
      },
    });
    try {
      await owner.prisma.member.create({
        data: {
          id: `${departing}-member`,
          organizationId: a.organizationId,
          userId: departing,
          role: "member",
          createdAt: new Date(),
        },
      });
      await owner.prisma.spaceMember.create({
        data: {
          id: `${departing}-space-member`,
          organizationId: a.organizationId,
          spaceId: a.spaceId,
          userId: departing,
          role: "member",
          createdAt: new Date(),
        },
      });
      await runAsTenant({ spaceId: a.spaceId, userId: departing }, async () => {
        await expect(
          db.member.update({ where: { id: `${departing}-member` }, data: { role: "owner" } }),
        ).rejects.toThrow(/row-level security|No record was found/);
        await db.member.delete({ where: { id: `${departing}-member` } });
        expect(await db.spaceMember.count({ where: { userId: departing } })).toBe(0);
      });
    } finally {
      await owner.prisma.member.deleteMany({ where: { userId: departing } });
      await owner.prisma.spaceMember.deleteMany({ where: { userId: departing } });
      await owner.prisma.user.delete({ where: { id: departing } });
    }
  });

  it("keeps the explicit system bypass available across both organizations", async () => {
    await runAsSystem("organization row-level security test", async () => {
      expect(
        await db.organization.count({
          where: { id: { in: fixtures.map((fixture) => fixture.organizationId) } },
        }),
      ).toBe(2);
      expect(await db.authorizationRole.count()).toBeGreaterThanOrEqual(2);
      expect(await db.authorizationDepartment.count()).toBeGreaterThanOrEqual(2);
      expect(
        await db.invitation.count({
          where: { id: { in: fixtures.map((fixture) => fixture.invitationId) } },
        }),
      ).toBe(2);
      await db.authorizationPolicyState.updateMany({
        where: { organizationId: { in: fixtures.map((fixture) => fixture.organizationId) } },
        data: { version: { increment: 1 } },
      });
    });
  });
});
