import { randomUUID } from "node:crypto";
import {
  asSystem,
  availableInSpace,
  beginOrganizationIntegrationCredential,
  completeOrganizationIntegrationCredential,
  configureOrganizationIntegrationMcpServer,
  createDb,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  publishOrganizationIntegration,
  resolveOrganizationIntegrationGrantForSubject,
  revokeOrganizationIntegrationCredential,
  rotateOrganizationIntegrationCredential,
  runAsTenant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

/**
 * The drills a gray release runs before widening: a key rotates, a key is revoked, a key
 * expires, and another organization's grant never reaches this one.
 */
describePostgres("organization integration release drills (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  async function workspace() {
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name: "Drill Owner", email: `${userId}@example.test` },
    });
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Drill",
        slug: organizationId,
        kind: "enterprise",
        createdAt: new Date(),
      },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: new Date() },
    });
    await system.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "Drill",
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
    const role = await system.authorizationRole.create({
      data: { organizationId, key: "owner", name: "owner", kind: "system" },
    });
    await system.authorizationRolePermission.create({
      data: { roleId: role.id, permissionKey: "organization:manage", scope: "organization" },
    });
    return { organizationId, spaceId, userId };
  }

  async function prepared(owner: { organizationId: string; spaceId: string; userId: string }) {
    const actor = { ...owner };
    const integration = await runAsTenant(actor, () =>
      createOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.example.test",
        name: "Drill MCP",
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
    const begun = await runAsTenant(actor, () =>
      beginOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialType: "api_key",
      }),
    );
    const credential = await runAsTenant(actor, () =>
      completeOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialId: begun.id,
        ciphertext: "sealed-one",
      }),
    );
    return { integration, credential, actor };
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    await system.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await system.user.deleteMany({ where: { id: { in: userIds } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("rotating a key raises its version and replaces the sealed reference", async () => {
    const owner = await workspace();
    const { integration, credential, actor } = await prepared(owner);
    const rotated = await runAsTenant(actor, () =>
      rotateOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialId: credential.id,
        ciphertext: "sealed-two",
      }),
    );
    expect(rotated.version).toBe(credential.version + 1);
    expect(rotated.status).toBe("active");
    const stored = await system.organizationIntegrationCredential.findUniqueOrThrow({
      where: { id: credential.id },
    });
    expect(stored.ciphertext).not.toBe("sealed-one");
    await runAsTenant(actor, () =>
      publishOrganizationIntegration(db.prisma, actor, {
        organizationId: owner.organizationId,
        id: integration.id,
      }),
    );
  });

  it("a revoked key cannot publish an integration again", async () => {
    const owner = await workspace();
    const { integration, credential, actor } = await prepared(owner);
    await runAsTenant(actor, () =>
      revokeOrganizationIntegrationCredential(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        credentialId: credential.id,
      }),
    );
    const stored = await system.organizationIntegrationCredential.findUniqueOrThrow({
      where: { id: credential.id },
    });
    expect(stored.status).toBe("revoked");
    expect(stored.ciphertext).toBeNull();
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("Add an active credential before publishing");
  });

  it("a key that expired is not active even while its status says it is", async () => {
    const owner = await workspace();
    const { integration, credential, actor } = await prepared(owner);
    await system.organizationIntegrationCredential.update({
      where: { id: credential.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await expect(
      runAsTenant(actor, () =>
        publishOrganizationIntegration(db.prisma, actor, {
          organizationId: owner.organizationId,
          id: integration.id,
        }),
      ),
    ).rejects.toThrow("Add an active credential before publishing");
  });

  it("resolves a grant only inside the organization that owns it", async () => {
    const owner = await workspace();
    const other = await workspace();
    const { integration } = await prepared(owner);
    const actor = { ...owner };
    await runAsTenant(actor, () =>
      createOrganizationIntegrationGrant(db.prisma, actor, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        principalType: "member",
        principalId: owner.userId,
      }),
    );
    const own = await runAsTenant(actor, () =>
      resolveOrganizationIntegrationGrantForSubject(db.prisma, {
        organizationId: owner.organizationId,
        integrationId: integration.id,
        userId: owner.userId,
        spaceId: owner.spaceId,
      }),
    );
    expect(own.allowed).toBe(true);
    const crossOrganization = await runAsTenant(actor, () =>
      resolveOrganizationIntegrationGrantForSubject(db.prisma, {
        organizationId: other.organizationId,
        integrationId: integration.id,
        userId: owner.userId,
        spaceId: other.spaceId,
      }),
    );
    expect(crossOrganization.allowed).toBe(false);
  });

  it("leaves personal connections and MCP servers exactly where they were", async () => {
    const owner = await workspace();
    await prepared(owner);
    const personalServer = await system.mcpServer.create({
      data: {
        id: randomUUID(),
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "My own server",
        transport: "streamable_http",
        endpoint: "https://personal.example.test/mcp",
        slug: `personal-${randomUUID()}`,
      },
    });
    const visible = await system.mcpServer.findMany({
      where: {
        ...availableInSpace({ spaceId: owner.spaceId, userId: owner.userId }),
        id: personalServer.id,
      },
    });
    expect(visible).toHaveLength(1);
    // The hub never rewrites a personal row into an organization one.
    expect(visible[0]?.integrationId).toBeNull();
  });
});
