import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  beginOrganizationIntegrationCredential,
  completeOrganizationIntegrationCredential,
  configureOrganizationIntegrationMcpServer,
  createDb,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  getOrganizationIntegrationDetail,
  getOrganizationIntegrationHealth,
  listOrganizationIntegrationHealth,
  organizationIntegrationAudit,
  organizationIntegrationOverview,
  organizationIntegrationUsage,
  publishOrganizationIntegration,
  runAsTenant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

const HOUR = 60 * 60 * 1_000;

describePostgres("organization integration console (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  async function workspace(role: "owner" | "member" = "owner") {
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name: `Console ${role}`, email: `${userId}@example.test` },
    });
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Console",
        slug: organizationId,
        kind: "enterprise",
        createdAt: new Date(),
      },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role, createdAt: new Date() },
    });
    await system.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "Console",
        isDefault: true,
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
    const authorizationRole = await system.authorizationRole.create({
      data: { organizationId, key: role, name: role, kind: "system" },
    });
    if (role === "owner")
      await system.authorizationRolePermission.create({
        data: {
          roleId: authorizationRole.id,
          permissionKey: "organization:manage",
          scope: "organization",
        },
      });
    return { organizationId, spaceId, userId };
  }

  /** A published MCP integration with a credential and a configured server. */
  async function published(owner: { organizationId: string; spaceId: string; userId: string }) {
    const actor = { ...owner };
    const integration = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.example.test",
        name: "Shared MCP",
      }),
    );
    await runAsTenant(actor, () =>
      configureOrganizationIntegrationMcpServer(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        transport: "streamable_http",
        endpoint: "https://mcp.example.test/mcp",
        enabled: true,
      }),
    );
    const credential = await runAsTenant(actor, () =>
      beginOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialType: "api_key",
      }),
    );
    await runAsTenant(actor, () =>
      completeOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialId: credential.id,
        ciphertext: "sealed-reference",
      }),
    );
    await runAsTenant(actor, () =>
      publishOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        id: integration.id,
      }),
    );
    return { integration, credential };
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    if (!system) return;
    await system.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await system.user.deleteMany({ where: { id: { in: userIds } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("publishes only when a shared server and an active credential exist", async () => {
    const owner = await workspace();
    const actor = { ...owner };
    const integration = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.example.test",
        name: "Needs a credential",
      }),
    );
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("Configure and enable the shared MCP server first");

    await runAsTenant(actor, () =>
      configureOrganizationIntegrationMcpServer(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        transport: "streamable_http",
        endpoint: "https://mcp.example.test/mcp",
        enabled: true,
      }),
    );
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("Add an active credential before publishing");

    const managed = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "managed",
        catalogKey: "composio",
        providerIdentity: "composio.example.test",
        name: "Shared app",
      }),
    );
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: managed.id,
        }),
      ),
    ).rejects.toThrow("Only MCP integrations can be published today");
  });

  it("reads a detail with credentials, server, grant and the people who touched it", async () => {
    const owner = await workspace();
    const actor = { ...owner };
    const { integration } = await published(owner);
    await runAsTenant(actor, () =>
      createOrganizationIntegrationGrant(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        principalType: "member",
        principalId: owner.userId,
        allowedTools: ["search"],
      }),
    );
    const detail = await runAsTenant(actor, () =>
      getOrganizationIntegrationDetail(db.prisma, actor, {
        organizationId: owner.organizationId,
        id: integration.id,
      }),
    );
    expect(detail.integration).toMatchObject({ id: integration.id, status: "connected" });
    expect(detail.createdByName).toBe("Console owner");
    expect(detail.credentials).toHaveLength(1);
    expect(detail.credentials[0]).toMatchObject({ credentialType: "api_key", status: "active" });
    expect(detail.mcpServer).toMatchObject({
      enabled: true,
      endpoint: "https://mcp.example.test/mcp",
    });
    expect(detail.grants).toHaveLength(1);
    // The secret reference never leaves the store, not even as a field.
    expect(JSON.stringify(detail)).not.toContain("sealed-reference");
  });

  it("counts calls by integration, tool and agent from the audit log", async () => {
    const owner = await workspace();
    const other = await workspace();
    const { integration } = await published(owner);
    const bot = await system.bot.create({
      data: {
        id: randomUUID(),
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Researcher",
        color: "blue",
      },
    });
    const now = new Date();
    await system.auditEvent.createMany({
      data: [
        {
          id: randomUUID(),
          organizationId: owner.organizationId,
          spaceId: owner.spaceId,
          actorType: "bot",
          actorId: bot.id,
          action: "tool.completed",
          targetType: "tool",
          targetId: `mcp__org-${integration.id}__search`,
          targetLabel: "Search",
          outcome: "success",
          metadata: { botId: bot.id, durationMs: 40 },
          createdAt: now,
        },
        {
          id: randomUUID(),
          organizationId: owner.organizationId,
          spaceId: owner.spaceId,
          actorType: "bot",
          actorId: bot.id,
          action: "tool.failed",
          targetType: "tool",
          targetId: `mcp__org-${integration.id}__search`,
          targetLabel: "Search",
          outcome: "failure",
          metadata: { botId: bot.id, durationMs: 120, reason: "provider_rate_limited" },
          createdAt: now,
        },
        {
          id: randomUUID(),
          organizationId: owner.organizationId,
          spaceId: owner.spaceId,
          actorType: "bot",
          actorId: bot.id,
          action: "tool.denied",
          targetType: "tool",
          targetId: `mcp__org-${integration.id}__write`,
          targetLabel: "Write",
          outcome: "denied",
          metadata: { botId: bot.id, decision: "deny", reason: "integration_grant_denied" },
          createdAt: now,
        },
        {
          id: randomUUID(),
          organizationId: owner.organizationId,
          spaceId: owner.spaceId,
          actorType: "bot",
          actorId: bot.id,
          action: "tool.completed",
          targetType: "tool",
          targetId: "read_file",
          targetLabel: "Read file",
          outcome: "success",
          metadata: { botId: bot.id, durationMs: 5 },
          createdAt: now,
        },
        {
          id: randomUUID(),
          organizationId: other.organizationId,
          spaceId: other.spaceId,
          actorType: "system",
          action: "tool.failed",
          targetType: "tool",
          targetId: `mcp__org-${integration.id}__search`,
          outcome: "failure",
          metadata: { reason: "outside_organization" },
          createdAt: new Date(now.getTime() + 1),
        },
      ],
    });
    const actor = { ...owner };
    const usage = await runAsTenant(actor, () =>
      organizationIntegrationUsage(db.prisma, actor, {
        organizationId: owner.organizationId,
        hours: 24,
      }),
    );
    expect(usage.totals).toMatchObject({ calls: 3, succeeded: 2, failed: 1, denied: 1 });
    expect(usage.totals.unattributed).toBe(1);
    expect(usage.byIntegration).toEqual([
      { integrationId: integration.id, name: "Shared MCP", calls: 2, failed: 1, denied: 1 },
    ]);
    expect(usage.byTool.map((tool) => tool.tool)).toEqual([
      `mcp__org-${integration.id}__search`,
      `mcp__org-${integration.id}__write`,
    ]);
    expect(usage.byAgent).toEqual([{ botId: bot.id, label: "Researcher", calls: 2 }]);
    expect(usage.errorCodes).toEqual([{ code: "provider_rate_limited", count: 1 }]);

    const overview = await runAsTenant(actor, () =>
      organizationIntegrationOverview(db.prisma, actor, {
        organizationId: owner.organizationId,
        hours: 24,
      }),
    );
    expect(overview.counts).toMatchObject({ installed: 1, connected: 1, agents: 0 });
    expect(overview.window).toMatchObject({ calls: 3, failed: 1, denied: 1, p50Ms: 40 });
    expect(overview.recentRotations).toHaveLength(0);

    const [health] = await runAsTenant(actor, () =>
      listOrganizationIntegrationHealth(db.prisma, actor, {
        organizationId: owner.organizationId,
        hours: 24,
      }),
    );
    expect(health).toMatchObject({ integrationId: integration.id, toolCount: null });
    expect(health?.window).toMatchObject({ calls: 2, failed: 1, denied: 1 });
    expect(health?.credentials[0]).toMatchObject({ credentialType: "api_key", status: "active" });

    const single = await runAsTenant(actor, () =>
      getOrganizationIntegrationHealth(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        hours: 24,
      }),
    );
    expect(single.integrationId).toBe(integration.id);

    const detail = await runAsTenant(actor, () =>
      getOrganizationIntegrationDetail(db.prisma, actor, {
        organizationId: owner.organizationId,
        id: integration.id,
      }),
    );
    expect(detail.lastUsedAt).toBe(now.toISOString());
  });

  it("reads back only the integration's own audit events, newest first", async () => {
    const owner = await workspace();
    const { integration } = await published(owner);
    const actor = { ...owner };
    const page = await runAsTenant(actor, () =>
      organizationIntegrationAudit(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        limit: 50,
      }),
    );
    const actions = page.events.map((event) => event.action);
    expect(actions).toContain("organization.integration.created");
    expect(actions).toContain("organization.integration.credential.activated");
    expect(actions).toContain("organization.integration.mcp.configured");
    expect(actions).toContain("organization.integration.published");
    // Newest first, and nothing from another integration.
    const times = page.events.map((event) => event.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    const next = await runAsTenant(actor, () =>
      organizationIntegrationAudit(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        cursor: page.events[0]!.id,
        limit: 1,
      }),
    );
    expect(next.events.map((event) => event.id)).toEqual([page.events[1]!.id]);
    expect(next.nextCursor).toBe(page.events[1]!.id);
    const other = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "mcp",
        catalogKey: "other-mcp",
        providerIdentity: "other.example.test",
        name: "Other",
      }),
    );
    const after = await runAsTenant(actor, () =>
      organizationIntegrationAudit(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        limit: 50,
      }),
    );
    expect(after.events.some((event) => event.targetId === other.id)).toBe(false);

    const sibling = await runAsTenant(actor, () =>
      organizationIntegrationAudit(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: other.id,
        limit: 1,
      }),
    );
    expect(sibling.events).toHaveLength(1);
    const fromWrongCursor = await runAsTenant(actor, () =>
      organizationIntegrationAudit(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        cursor: sibling.events[0]!.id,
        limit: 1,
      }),
    );
    expect(fromWrongCursor).toEqual({ events: [], nextCursor: null });
  });

  it("refuses every read of another organization's integration", async () => {
    const owner = await workspace();
    const stranger = await workspace();
    const { integration } = await published(owner);
    const other = { ...stranger };
    // The console only ever reads inside the caller's own organization.
    await expect(
      runAsTenant(other, () =>
        getOrganizationIntegrationDetail(db.prisma, other, {
          organizationId: owner.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("Integration not found");
    await expect(
      runAsTenant(other, () =>
        organizationIntegrationAudit(db.prisma, other, {
          organizationId: owner.organizationId,
          integrationId: integration.id,
          limit: 10,
        }),
      ),
    ).rejects.toThrow("Integration not found");
  });

  it("keeps a member of the organization out of the console", async () => {
    const owner = await workspace();
    const member = await workspace("member");
    const { integration } = await published(owner);
    const actor = { ...member };
    await expect(
      runAsTenant(actor, () =>
        organizationIntegrationOverview(db.prisma, actor, {
          organizationId: member.organizationId,
          hours: 24,
        }),
      ),
    ).rejects.toThrow("You cannot manage this organization");
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: member.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("You cannot manage this organization");
  });

  it("counts an expiring credential and the integration's own failing call", async () => {
    const owner = await workspace();
    const { integration, credential } = await published(owner);
    await system.organizationIntegrationCredential.update({
      where: { id: credential.id },
      data: { expiresAt: new Date(Date.now() + 2 * HOUR) },
    });
    await system.auditEvent.create({
      data: {
        id: randomUUID(),
        organizationId: owner.organizationId,
        spaceId: owner.spaceId,
        actorType: "bot",
        action: "tool.failed",
        targetType: "tool",
        targetId: `mcp__org-${integration.id}__search`,
        outcome: "failure",
        metadata: { durationMs: 10, reason: "timeout" },
        createdAt: new Date(),
      },
    });
    const actor = { ...owner };
    const overview = await runAsTenant(actor, () =>
      organizationIntegrationOverview(db.prisma, actor, {
        organizationId: owner.organizationId,
        hours: 24,
      }),
    );
    expect(overview.attention.expiringCredentials).toBe(1);
    expect(overview.window).toMatchObject({ calls: 1, failed: 1 });
  });
});
