import { randomUUID } from "node:crypto";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  createDb,
  createOrganizationIntegration,
  disableOrganizationIntegration,
  listOrganizationIntegrations,
  removeOrganizationIntegration,
  runAsTenant,
  updateOrganizationIntegration,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("organization integration resources (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  async function workspace(
    kind: "enterprise" | "personal",
    role: "owner" | "member",
  ): Promise<{ organizationId: string; spaceId: string; userId: string }> {
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const createdAt = new Date();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name: "Integration owner", email: `${userId}@example.test` },
    });
    await system.organization.create({
      data: { id: organizationId, name: "Integrations", slug: organizationId, kind, createdAt },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role, createdAt },
    });
    await system.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "Integrations",
        isDefault: true,
        createdByUserId: userId,
      },
    });
    await system.spaceMember.create({
      data: { id: randomUUID(), spaceId, organizationId, userId, role: "owner", createdAt },
    });
    const roleKey = role === "owner" ? "owner" : "member";
    const authorizationRole = await system.authorizationRole.create({
      data: { organizationId, key: roleKey, name: roleKey, kind: "system" },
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

  it("creates, updates and removes an enterprise integration with audit", async () => {
    const owner = await workspace("enterprise", "owner");
    const actor = { ...owner };
    const created = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.example.test",
        name: "Shared MCP",
      }),
    );
    expect(created).toMatchObject({
      organizationId: owner.organizationId,
      kind: "mcp",
      status: "pending",
      configRevision: 1,
    });

    const connected = await runAsTenant(actor, () =>
      updateOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        id: created.id,
        status: "connected",
        safetyConfig: { allowedHosts: ["mcp.example.test"], allowPrivateEndpoints: false },
      }),
    );
    expect(connected).toMatchObject({ status: "connected", configRevision: 2 });

    const disabled = await runAsTenant(actor, () =>
      disableOrganizationIntegration(db.prisma, actor, created.id),
    );
    expect(disabled.status).toBe("disabled");

    await expect(
      runAsTenant(actor, () =>
        updateOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: created.id,
          status: "connected",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    await runAsTenant(actor, () => removeOrganizationIntegration(db.prisma, actor, created.id));
    await expect(
      system.organizationIntegrationResource.findUnique({ where: { id: created.id } }),
    ).resolves.toBeNull();

    const audit = await system.auditEvent.findMany({
      where: { organizationId: owner.organizationId },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        "organization.integration.created",
        "organization.integration.updated",
        "organization.integration.disabled",
        "organization.integration.deleted",
      ]),
    );
  });

  it("keeps resources inside their organization and off personal workspaces", async () => {
    const enterprise = await workspace("enterprise", "owner");
    const other = await workspace("enterprise", "owner");
    const personal = await workspace("personal", "owner");
    const created = await runAsTenant(enterprise, () =>
      createOrganizationIntegration(db.prisma, enterprise, {
        organizationId: enterprise.organizationId,
        kind: "openapi",
        catalogKey: "openapi",
        providerIdentity: "api.example.test",
        name: "Shared API",
      }),
    );

    await expect(
      runAsTenant(other, () => listOrganizationIntegrations(db.prisma, other)),
    ).resolves.toEqual([]);
    await expect(
      runAsTenant(other, () =>
        updateOrganizationIntegration(db.prisma, other, {
          organizationId: enterprise.organizationId,
          id: created.id,
          name: "Taken over",
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(personal, () =>
        createOrganizationIntegration(db.prisma, personal, {
          organizationId: personal.organizationId,
          kind: "mcp",
          catalogKey: "remote-mcp",
          providerIdentity: "personal.example.test",
          name: "Personal",
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    const direct = await runAsTenant(enterprise, () =>
      db.prisma.organizationIntegrationResource.findMany(),
    );
    expect(direct.map((row) => row.id)).toEqual([created.id]);
    const otherDirect = await runAsTenant(other, () =>
      db.prisma.organizationIntegrationResource.findMany(),
    );
    expect(otherDirect).toEqual([]);
  });

  it("refuses a member without organization management permission", async () => {
    const member = await workspace("enterprise", "member");
    await expect(
      runAsTenant(member, () =>
        createOrganizationIntegration(db.prisma, member, {
          organizationId: member.organizationId,
          kind: "graphql",
          catalogKey: "graphql",
          providerIdentity: "graphql.example.test",
          name: "Shared GraphQL",
        }),
      ),
    ).rejects.toBeInstanceOf(ClientError);
  });
});
