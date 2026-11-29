import { randomUUID } from "node:crypto";
import { resolveOrganizationIntegrationGrant } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  assignOrganizationIntegrationMcpBot,
  configureOrganizationIntegrationMcpServer,
  createDb,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  integrationGrantsFor,
  listOrganizationIntegrationMcpServers,
  removeOrganizationIntegrationMcpServer,
  runAsSystem,
  runAsTenant,
  unassignOrganizationIntegrationMcpBot,
  updateOrganizationIntegrationMcpServer,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("organization MCP sharing (PostgreSQL)", () => {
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
  }

  async function workspace(kind: "enterprise" | "personal"): Promise<Workspace> {
    const owner = asSystem(prisma);
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const memberId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "MCP owner", email: `${userId}@example.test` },
    });
    await owner.organization.create({
      data: { id: organizationId, name: "MCP", slug: organizationId, kind, createdAt: new Date() },
    });
    await owner.member.create({
      data: { id: memberId, organizationId, userId, role: "owner", createdAt: new Date() },
    });
    await owner.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "MCP",
        isDefault: true,
        createdByUserId: userId,
      },
    });
    // The member exists before its default space, so the trigger added nothing.
    await owner.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const role = await owner.authorizationRole.create({
      data: { organizationId, key: "owner", name: "owner", kind: "system" },
    });
    await owner.authorizationRolePermission.create({
      data: { roleId: role.id, permissionKey: "organization:manage", scope: "organization" },
    });
    return { organizationId, spaceId, userId, memberId, roleId: role.id };
  }

  async function addMember(organization: Workspace): Promise<Workspace> {
    const owner = asSystem(prisma);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "MCP member", email: `${userId}@example.test` },
    });
    await owner.member.create({
      data: {
        id: memberId,
        organizationId: organization.organizationId,
        userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    // The member trigger adds the member to the organization's default space.
    return {
      organizationId: organization.organizationId,
      spaceId: organization.spaceId,
      userId,
      memberId,
      roleId: organization.roleId,
    };
  }

  function integration(actor: Workspace) {
    return runAsTenant(actor, () =>
      createOrganizationIntegration(prisma, actor, {
        organizationId: actor.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.sharing.example.test",
        name: "Shared MCP",
      }),
    );
  }

  function configure(
    actor: Workspace,
    integrationId: string,
    overrides: Partial<{ endpoint: string; name: string }> = {},
  ) {
    return runAsTenant(actor, () =>
      configureOrganizationIntegrationMcpServer(prisma, actor, {
        organizationId: actor.organizationId,
        integrationId,
        transport: "streamable_http",
        endpoint: overrides.endpoint ?? "https://mcp.sharing.example.test/rpc",
        enabled: true,
        ...(overrides.name ? { name: overrides.name } : {}),
      }),
    );
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
  });

  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("mcp sharing fixture cleanup", async () => {
      const owner = asSystem(prisma);
      await owner.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await owner.user.deleteMany({ where: { id: { in: userIds } } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("configures one shared server per integration and audits every change", async () => {
    const owner = await workspace("enterprise");
    const resource = await integration(owner);

    const created = await configure(owner, resource.id);
    expect(created).toMatchObject({
      organizationId: owner.organizationId,
      integrationId: resource.id,
      name: "Shared MCP",
      transport: "streamable_http",
      endpoint: "https://mcp.sharing.example.test/rpc",
      enabled: true,
      revision: 1,
      assignments: [],
    });

    const row = await asSystem(prisma).mcpServer.findFirst({
      where: { integrationId: resource.id },
    });
    expect(row).toMatchObject({ secretId: null, enabled: true, spaceId: owner.spaceId });
    expect(row?.slug).toBe(`org-${resource.id}`);

    const reconfigured = await configure(owner, resource.id, { name: "Renamed" });
    expect(reconfigured.id).toBe(created.id);
    expect(reconfigured.name).toBe("Renamed");
    expect(reconfigured.revision).toBe(2);

    const updated = await runAsTenant(owner, () =>
      updateOrganizationIntegrationMcpServer(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        endpoint: "https://mcp2.sharing.example.test/rpc",
      }),
    );
    expect(updated.endpoint).toBe("https://mcp2.sharing.example.test/rpc");
    expect(updated.revision).toBe(3);

    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: created.id, revision: 3 }]);

    // A shared server never gains a personal secret.
    const secret = await asSystem(prisma).secret.create({
      data: {
        id: randomUUID(),
        userId: owner.userId,
        spaceId: null,
        kind: "mcp",
        ciphertext: "sealed",
      },
    });
    await expect(
      asSystem(prisma).mcpServer.update({
        where: { id: created.id },
        data: { secretId: secret.id },
      }),
    ).rejects.toThrow();

    await runAsTenant(owner, () =>
      removeOrganizationIntegrationMcpServer(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
      }),
    );
    await expect(
      asSystem(prisma).mcpServer.findFirst({ where: { integrationId: resource.id } }),
    ).resolves.toBeNull();

    const audit = await asSystem(prisma).auditEvent.findMany({
      where: {
        organizationId: owner.organizationId,
        targetType: "organization_integration_mcp_server",
      },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual([
      "organization.integration.mcp.configured",
      "organization.integration.mcp.configured",
      "organization.integration.mcp.updated",
      "organization.integration.mcp.removed",
    ]);
  });

  it("assigns the shared server to an agent and removes the assignment", async () => {
    const owner = await workspace("enterprise");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);
    const bot = await asSystem(prisma).bot.create({
      data: {
        id: randomUUID(),
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Researcher",
        color: "#000000",
      },
    });

    const assignment = await runAsTenant(owner, () =>
      assignOrganizationIntegrationMcpBot(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        botId: bot.id,
        allowAllTools: true,
        allowedTools: ["search"],
      }),
    );
    expect(assignment).toEqual({
      botId: bot.id,
      spaceId: owner.spaceId,
      allowAllTools: true,
      allowedTools: ["search"],
    });

    await expect(
      runAsTenant(owner, () =>
        assignOrganizationIntegrationMcpBot(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          botId: "bot-that-does-not-exist",
          allowAllTools: true,
          allowedTools: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });

    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: server.id, assignments: [{ botId: bot.id }] }]);

    await runAsTenant(owner, () =>
      unassignOrganizationIntegrationMcpBot(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        botId: bot.id,
      }),
    );
    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: server.id, assignments: [] }]);

    const audit = await asSystem(prisma).auditEvent.findMany({
      where: {
        organizationId: owner.organizationId,
        targetType: "organization_integration_mcp_assignment",
      },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual([
      "organization.integration.mcp.assigned",
      "organization.integration.mcp.unassigned",
    ]);
  });

  it("keeps a shared server inside its organization and its grants decide agent access", async () => {
    const owner = await workspace("enterprise");
    const other = await workspace("enterprise");
    const member = await addMember(owner);
    const personal = await workspace("personal");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);

    await expect(
      runAsTenant(other, () => listOrganizationIntegrationMcpServers(prisma, other)),
    ).resolves.toEqual([]);
    await expect(
      runAsTenant(other, () =>
        configureOrganizationIntegrationMcpServer(prisma, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          transport: "streamable_http",
          endpoint: "https://evil.example.test/rpc",
          enabled: true,
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(member, () => listOrganizationIntegrationMcpServers(prisma, member)),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      runAsTenant(personal, () =>
        configureOrganizationIntegrationMcpServer(prisma, personal, {
          organizationId: personal.organizationId,
          integrationId: resource.id,
          transport: "streamable_http",
          endpoint: "https://mcp.sharing.example.test/rpc",
          enabled: true,
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    // A member reaches the organization's shared server from their own space.
    const visible = await runAsTenant(member, () =>
      prisma.mcpServer.findFirst({ where: { id: server.id } }),
    );
    expect(visible?.id).toBe(server.id);
    const hidden = await runAsTenant(other, () =>
      prisma.mcpServer.findFirst({ where: { id: server.id } }),
    );
    expect(hidden).toBeNull();

    const grants = await runAsTenant(owner, () =>
      integrationGrantsFor(prisma, owner.organizationId, resource.id),
    );
    const withoutGrant = resolveOrganizationIntegrationGrant({
      subject: {
        userId: member.userId,
        organizationId: member.organizationId,
        spaceId: member.spaceId,
        roleIds: [member.roleId],
        departmentIds: [],
      },
      integrationId: resource.id,
      grants,
      toolName: "search",
    });
    expect(withoutGrant).toMatchObject({ allowed: false, reason: "no_grant" });

    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        allowedTools: ["search"],
      }),
    );
    const withGrant = resolveOrganizationIntegrationGrant({
      subject: {
        userId: member.userId,
        organizationId: member.organizationId,
        spaceId: member.spaceId,
        roleIds: [member.roleId],
        departmentIds: [],
      },
      integrationId: resource.id,
      grants: await runAsTenant(owner, () =>
        integrationGrantsFor(prisma, owner.organizationId, resource.id),
      ),
      toolName: "search",
    });
    expect(withGrant).toMatchObject({ allowed: true, reason: "allowed" });

    // Another organization never sees the row, even by id.
    const outsider = await runAsTenant(other, () =>
      prisma.mcpServer.findMany({ where: { integrationId: resource.id } }),
    );
    expect(outsider).toEqual([]);
  });
});
