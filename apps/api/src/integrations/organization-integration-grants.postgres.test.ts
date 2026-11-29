import { randomUUID } from "node:crypto";
import { resolveOrganizationIntegrationGrant } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  createDb,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  integrationGrantsFor,
  listOrganizationIntegrationGrants,
  removeOrganizationIntegrationGrant,
  resolveOrganizationIntegrationGrantForSubject,
  runAsSystem,
  runAsTenant,
  simulateOrganizationIntegrationGrant,
  updateOrganizationIntegrationGrant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("organization integration grants (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  interface Workspace {
    organizationId: string;
    spaceId: string;
    userId: string;
    memberId: string;
    roleId: string;
    departmentId: string;
  }

  async function workspace(
    kind: "enterprise" | "personal",
    role: "owner" | "member",
  ): Promise<Workspace> {
    const owner = asSystem(prisma);
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const memberId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "Grant owner", email: `${userId}@example.test` },
    });
    await owner.organization.create({
      data: {
        id: organizationId,
        name: "Grants",
        slug: organizationId,
        kind,
        createdAt: new Date(),
      },
    });
    await owner.member.create({
      data: { id: memberId, organizationId, userId, role, createdAt: new Date() },
    });
    await owner.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "Grants",
        isDefault: true,
        createdByUserId: userId,
      },
    });
    await owner.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId,
        userId,
        role,
        createdAt: new Date(),
      },
    });
    const authorizationRole = await owner.authorizationRole.create({
      data: { organizationId, key: role, name: role, kind: "system" },
    });
    const department = await owner.authorizationDepartment.create({
      data: { organizationId, name: `Department ${randomUUID()}` },
    });
    await owner.authorizationMemberDepartment.create({
      data: { memberId, departmentId: department.id, organizationId },
    });
    if (role === "owner")
      await owner.authorizationRolePermission.create({
        data: {
          roleId: authorizationRole.id,
          permissionKey: "organization:manage",
          scope: "organization",
        },
      });
    return {
      organizationId,
      spaceId,
      userId,
      memberId,
      roleId: authorizationRole.id,
      departmentId: department.id,
    };
  }

  async function addMember(organization: Workspace, role: "owner" | "member"): Promise<Workspace> {
    const owner = asSystem(prisma);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "Grant member", email: `${userId}@example.test` },
    });
    await owner.member.create({
      data: {
        id: memberId,
        organizationId: organization.organizationId,
        userId,
        role,
        createdAt: new Date(),
      },
    });
    // The member trigger adds the new member to the organization's default space.
    const authorizationRole = await owner.authorizationRole.create({
      data: {
        organizationId: organization.organizationId,
        key: `member-${randomUUID()}`,
        name: "Member",
        kind: "custom",
      },
    });
    await owner.authorizationMemberRole.create({
      data: {
        memberId,
        roleId: authorizationRole.id,
        organizationId: organization.organizationId,
      },
    });
    if (role === "owner")
      await owner.authorizationRolePermission.create({
        data: {
          roleId: authorizationRole.id,
          permissionKey: "organization:manage",
          scope: "organization",
        },
      });
    return {
      organizationId: organization.organizationId,
      spaceId: organization.spaceId,
      userId,
      memberId,
      roleId: authorizationRole.id,
      departmentId: organization.departmentId,
    };
  }

  async function integration(actor: Workspace) {
    return runAsTenant(actor, () =>
      createOrganizationIntegration(prisma, actor, {
        organizationId: actor.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.grants.example.test",
        name: "Shared MCP",
      }),
    );
  }

  function resolve(
    actor: Workspace,
    integrationId: string,
    extra: { agentId?: string; toolName?: string } = {},
  ) {
    return runAsTenant(actor, () =>
      resolveOrganizationIntegrationGrantForSubject(prisma, {
        organizationId: actor.organizationId,
        integrationId,
        userId: actor.userId,
        spaceId: actor.spaceId,
        ...extra,
      }),
    );
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
  });

  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("grant fixture cleanup", async () => {
      const owner = asSystem(prisma);
      await owner.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await owner.user.deleteMany({ where: { id: { in: userIds } } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("creates, updates, lists and removes a grant while auditing it", async () => {
    const owner = await workspace("enterprise", "owner");
    const member = await addMember(owner, "member");
    const resource = await integration(owner);

    const created = await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        allowedTools: ["search", " search ", ""],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );
    expect(created).toMatchObject({
      principalType: "member",
      principalId: member.userId,
      permissionMode: "allow",
      allowedTools: ["search"],
      createdByUserId: owner.userId,
    });

    await expect(
      runAsTenant(owner, () =>
        createOrganizationIntegrationGrant(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          principalType: "member",
          principalId: member.userId,
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    await expect(
      runAsTenant(owner, () =>
        createOrganizationIntegrationGrant(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          principalType: "member",
          principalId: member.userId,
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        }),
      ),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    const updated = await runAsTenant(owner, () =>
      updateOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        grantId: created.id,
        allowedTools: ["search", "read"],
      }),
    );
    expect(updated.allowedTools).toEqual(["search", "read"]);

    await expect(
      runAsTenant(owner, () =>
        updateOrganizationIntegrationGrant(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          grantId: created.id,
        }),
      ),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    await expect(
      runAsTenant(owner, () =>
        listOrganizationIntegrationGrants(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).resolves.toEqual([updated]);

    const allowed = await runAsTenant(owner, () =>
      simulateOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        toolName: "read",
      }),
    );
    expect(allowed).toMatchObject({ allowed: true, reason: "allowed", grantIds: [created.id] });

    const refused = await runAsTenant(owner, () =>
      simulateOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        toolName: "delete",
      }),
    );
    expect(refused).toMatchObject({ allowed: false, reason: "tool_not_allowed" });

    const unmanaged = await runAsTenant(owner, () =>
      simulateOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "role",
        principalId: member.roleId,
        toolName: "read",
      }),
    );
    expect(unmanaged).toMatchObject({ allowed: false, reason: "no_grant" });

    await runAsTenant(owner, () =>
      removeOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        grantId: created.id,
      }),
    );
    await expect(
      runAsTenant(owner, () =>
        listOrganizationIntegrationGrants(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).resolves.toEqual([]);

    const audit = await asSystem(prisma).auditEvent.findMany({
      where: { organizationId: owner.organizationId, targetType: "organization_integration_grant" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual([
      "organization.integration.grant.created",
      "organization.integration.grant.updated",
      "organization.integration.grant.deleted",
    ]);
  });

  it("resolves role, department, member, agent and space grants with deny winning", async () => {
    const owner = await workspace("enterprise", "owner");
    const member = await addMember(owner, "member");
    const resource = await integration(owner);
    const bot = await asSystem(prisma).bot.create({
      data: {
        id: randomUUID(),
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Researcher",
        color: "#000000",
      },
    });

    const allowAll = await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "role",
        principalId: member.roleId,
      }),
    );
    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "department",
        principalId: member.departmentId,
        allowedTools: ["search"],
      }),
    );
    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        permissionMode: "deny",
        deniedTools: ["delete"],
      }),
    );
    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "agent",
        principalId: bot.id,
        allowedTools: ["search"],
      }),
    );
    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "space",
        principalId: owner.spaceId,
      }),
    );

    const withoutTool = await resolve(member, resource.id);
    expect(withoutTool).toMatchObject({ allowed: true, reason: "allowed" });

    await expect(resolve(member, resource.id, { toolName: "search" })).resolves.toMatchObject({
      allowed: true,
      reason: "allowed",
    });
    await expect(resolve(member, resource.id, { toolName: "delete" })).resolves.toMatchObject({
      allowed: false,
      reason: "tool_denied",
    });
    await expect(resolve(member, resource.id, { toolName: "write" })).resolves.toMatchObject({
      allowed: true,
      reason: "allowed",
    });

    const agentAllowed = await resolve(owner, resource.id, {
      agentId: bot.id,
      toolName: "search",
    });
    expect(agentAllowed.allowed).toBe(true);
    const agentRefused = await resolve(owner, resource.id, {
      agentId: "agent-without-grant",
      toolName: "search",
    });
    // The owner's space and role grants still match, so only the grant ids differ.
    expect(agentRefused.grantIds).not.toContain(
      (
        await runAsTenant(owner, () =>
          listOrganizationIntegrationGrants(prisma, owner, {
            organizationId: owner.organizationId,
            integrationId: resource.id,
          }),
        )
      ).find((grant) => grant.principalType === "agent")!.id,
    );

    await expect(resolve(owner, resource.id)).resolves.toMatchObject({
      allowed: true,
      reason: "allowed",
    });

    const grants = await runAsTenant(owner, () =>
      integrationGrantsFor(prisma, owner.organizationId, resource.id),
    );
    const expiredDecision = resolveOrganizationIntegrationGrant({
      subject: {
        userId: member.userId,
        organizationId: member.organizationId,
        spaceId: member.spaceId,
        roleIds: [member.roleId],
        departmentIds: [member.departmentId],
      },
      integrationId: resource.id,
      grants: grants.map((grant) => ({
        ...grant,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      })),
    });
    expect(expiredDecision).toMatchObject({ allowed: false, reason: "no_grant" });

    await runAsTenant(owner, () =>
      removeOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        grantId: allowAll.id,
      }),
    );
    const afterRevoke = await resolve(member, resource.id, { toolName: "search" });
    expect(afterRevoke.grantIds).not.toContain(allowAll.id);
  });

  it("keeps grants inside their organization and validates every principal", async () => {
    const owner = await workspace("enterprise", "owner");
    const other = await workspace("enterprise", "owner");
    const outsider = await addMember(owner, "member");
    const personal = await workspace("personal", "owner");
    const resource = await integration(owner);
    const created = await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: owner.userId,
      }),
    );

    await expect(
      runAsTenant(other, () =>
        listOrganizationIntegrationGrants(prisma, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(other, () =>
        createOrganizationIntegrationGrant(prisma, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          principalType: "member",
          principalId: other.userId,
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(outsider, () =>
        listOrganizationIntegrationGrants(prisma, outsider, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      runAsTenant(personal, () =>
        listOrganizationIntegrationGrants(prisma, personal, {
          organizationId: personal.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    for (const [principalType, principalId] of [
      ["role", other.roleId],
      ["department", other.departmentId],
      ["member", other.userId],
      ["space", other.spaceId],
      ["agent", "bot-that-does-not-exist"],
    ] as const) {
      await expect(
        runAsTenant(owner, () =>
          createOrganizationIntegrationGrant(prisma, owner, {
            organizationId: owner.organizationId,
            integrationId: resource.id,
            principalType,
            principalId,
          }),
        ),
      ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    }

    await expect(
      runAsTenant(other, () => prisma.organizationIntegrationGrant.findMany()),
    ).resolves.toEqual([]);
    await expect(
      runAsTenant(owner, () => prisma.organizationIntegrationGrant.findMany()),
    ).resolves.toMatchObject([{ id: created.id }]);
    await expect(resolve(outsider, resource.id)).resolves.toMatchObject({
      allowed: false,
      reason: "no_grant",
      grantIds: [],
    });
  });
});
