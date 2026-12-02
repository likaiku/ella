import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationWithDefaultSpace } from "../account/bootstrap-user.js";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { organizationOverview } from "./organization-overview.js";

const runtimeUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && runtimeUrl ? describe : describe.skip;

describePostgres("organization overview (PostgreSQL)", () => {
  const userA = randomUUID();
  const userB = randomUUID();
  const outsider = randomUUID();
  const orgA = randomUUID();
  const orgB = randomUUID();
  const emptyOrg = randomUUID();
  const deletingSpaceId = randomUUID();
  let handle: ReturnType<typeof createDb> | undefined;
  let prisma: PrismaClient;
  let system: PrismaClient;

  beforeAll(async () => {
    handle = createDb(runtimeUrl!);
    prisma = handle.prisma;
    system = asSystem(prisma);
    await system.user.createMany({
      data: [userA, userB, outsider].map((id) => ({
        id,
        name: "Overview test",
        email: `${id}@example.test`,
        emailVerified: false,
      })),
    });
    for (const [id, userId] of [
      [orgA, userA],
      [orgB, userB],
      [emptyOrg, userA],
    ] as const) {
      await createOrganizationWithDefaultSpace(system, {
        userId,
        orgId: id,
        name: "Overview test",
        slug: id,
        kind: "enterprise",
      });
    }
    await system.space.create({
      data: {
        id: deletingSpaceId,
        organizationId: orgA,
        name: "Retiring",
        deletingAt: new Date("2026-01-01T00:00:00.000Z"),
        createdByUserId: userA,
      },
    });
    const botA = randomUUID();
    const botDeleting = randomUUID();
    const botB = randomUUID();
    await system.bot.createMany({
      data: [
        { id: botA, spaceId: orgA, userId: userA, name: "Channel A", color: "#000" },
        {
          id: botDeleting,
          spaceId: deletingSpaceId,
          userId: userA,
          name: "Channel retiring",
          color: "#000",
        },
        { id: botB, spaceId: orgB, userId: userB, name: "Channel B", color: "#000" },
      ],
    });
    await system.session.createMany({
      data: [orgA, orgA, emptyOrg].map((activeOrganizationId) => ({
        id: randomUUID(),
        userId: userA,
        activeOrganizationId,
        token: randomUUID(),
        expiresAt: new Date(Date.now() + 86400000),
      })),
    });
    await system.usageRecord.create({
      data: {
        spaceId: orgA,
        userId: userA,
        provider: "test",
        model: "test",
        totalTokens: 120,
        costUsd: 1.5,
      },
    });
    for (const [spaceId, botId, userId, healthStatus, status] of [
      [orgA, botA, userA, "healthy", "active"],
      [deletingSpaceId, botDeleting, userA, "unhealthy", "active"],
      [orgA, botA, userA, "unhealthy", "disabled"],
      [orgB, botB, userB, "unhealthy", "active"],
    ] as const) {
      await system.messagingInstallation.create({
        data: {
          spaceId,
          botId,
          userId,
          provider: "test",
          workspaceId: randomUUID(),
          workspaceName: "Test",
          healthStatus,
          status,
          healthCheckedAt: new Date(),
        },
      });
    }
    const integration = await system.organizationIntegrationResource.create({
      data: {
        organizationId: orgA,
        kind: "mcp",
        catalogKey: "test",
        providerIdentity: "test",
        name: "Org probe",
        createdBy: userA,
        updatedBy: userA,
        status: "connected",
      },
    });
    await system.mcpServer.create({
      data: {
        spaceId: orgA,
        userId: userA,
        integrationId: integration.id,
        slug: "org-check",
        name: "Org check",
        transport: "http",
        healthStatus: "ok",
        healthCheckedAt: new Date(),
      },
    });
    await system.mcpServer.create({
      data: {
        spaceId: orgA,
        userId: userA,
        slug: "personal",
        name: "Personal",
        transport: "http",
        healthStatus: "error",
        healthCheckedAt: new Date(),
      },
    });

    await seedMessages(system, {
      spaceId: orgA,
      botId: botA,
      userId: userA,
      key: `live-a-${orgA}`,
      count: 2,
    });
    await seedMessages(system, {
      spaceId: deletingSpaceId,
      botId: botDeleting,
      userId: userA,
      key: `gone-a-${orgA}`,
      count: 1,
    });
    await seedMessages(system, {
      spaceId: orgB,
      botId: botB,
      userId: userB,
      key: `live-b-${orgB}`,
      count: 3,
    });
  });

  afterAll(async () => {
    if (!handle) return;
    await system.organizationIntegrationResource.deleteMany({ where: { organizationId: orgA } });
    await system.organization.deleteMany({
      where: { id: { in: [orgA, orgB, emptyOrg] } },
    });
    await system.user.deleteMany({ where: { id: { in: [userA, userB, outsider] } } });
    await handle.prisma.$disconnect();
    await handle.pool.end();
  });

  it("counts only that organization's live external messages", async () => {
    const home = await runAsTenant({ spaceId: orgA, userId: userA }, () =>
      organizationOverview(prisma, { organizationId: orgA, userId: userA }),
    );
    const other = await runAsTenant({ spaceId: orgB, userId: userB }, () =>
      organizationOverview(prisma, { organizationId: orgB, userId: userB }),
    );
    const empty = await runAsTenant({ spaceId: emptyOrg, userId: userA }, () =>
      organizationOverview(prisma, { organizationId: emptyOrg, userId: userA }),
    );

    expect(home.channelMessages).toEqual({
      source: "external_message",
      availability: "available",
      value: 2,
    });
    expect(other.channelMessages).toEqual({
      source: "external_message",
      availability: "available",
      value: 3,
    });
    expect(empty.channelMessages).toEqual({
      source: "external_message",
      availability: "available",
      value: 0,
    });
    expect(home).toMatchObject({
      activeMembers: { value: 1 },
      agents: { value: 1 },
      members: { value: 1 },
      usageTokens: { value: 120 },
      usageCostUsd: { value: 1.5 },
      knowledgeDocuments: { availability: "available", value: 0 },
      health: { availability: "available", value: "healthy" },
    });
    expect(other.health.value).toBe("degraded");
    expect(empty.health).toEqual({
      source: "messaging_installation_and_organization_mcp_server",
      availability: "unavailable",
    });
    await system.mcpServer.updateMany({
      where: { spaceId: orgA, integrationId: { not: null } },
      data: { healthStatus: "error" },
    });
    const degraded = await runAsTenant({ spaceId: orgA, userId: userA }, () =>
      organizationOverview(prisma, { organizationId: orgA, userId: userA }),
    );
    expect(degraded.health.value).toBe("degraded");
  });

  it("refuses another organization's overview", async () => {
    await expect(
      runAsTenant({ spaceId: orgA, userId: userA }, () =>
        organizationOverview(prisma, { organizationId: orgB, userId: userA }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      runAsTenant({ spaceId: orgA, userId: outsider }, () =>
        organizationOverview(prisma, { organizationId: orgA, userId: outsider }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
  });
});

async function seedMessages(
  system: PrismaClient,
  input: { spaceId: string; botId: string; userId: string; key: string; count: number },
): Promise<void> {
  const conversation = await system.externalConversation.create({
    data: {
      provider: "test",
      workspaceId: input.spaceId,
      externalKey: input.key,
      conversationId: input.key,
      spaceId: input.spaceId,
      botId: input.botId,
      userId: input.userId,
    },
  });
  await system.externalMessage.createMany({
    data: Array.from({ length: input.count }, (_, index) => ({
      externalConversationId: conversation.id,
      providerEventId: `${input.key}-${index}`,
      senderId: "sender",
      senderName: "Sender",
      content: "hello",
    })),
  });
}
