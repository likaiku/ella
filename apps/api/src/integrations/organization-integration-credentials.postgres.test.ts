import { randomUUID } from "node:crypto";
import { EncryptedSecretStore, withSecretPersistence } from "@ella/adapters";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  createDb,
  createOrganizationIntegration,
  runAsSystem,
  runAsTenant,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  beginEnterpriseCredential,
  completeEnterpriseCredential,
  listEnterpriseCredentials,
  revokeEnterpriseCredential,
  rotateEnterpriseCredential,
} from "./organization-integration-credentials.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("organization integration credentials (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const secrets = new EncryptedSecretStore("fake-organization-credential-test-key");
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  async function workspace(
    kind: "enterprise" | "personal",
    role: "owner" | "member",
  ): Promise<{ organizationId: string; spaceId: string; userId: string }> {
    const owner = asSystem(prisma);
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "Credential owner", email: `${userId}@example.test` },
    });
    await owner.organization.create({
      data: {
        id: organizationId,
        name: "Credentials",
        slug: organizationId,
        kind,
        createdAt: new Date(),
      },
    });
    await owner.member.create({
      data: { id: randomUUID(), organizationId, userId, role, createdAt: new Date() },
    });
    await owner.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "Credentials",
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
        role: "owner",
        createdAt: new Date(),
      },
    });
    const authorizationRole = await owner.authorizationRole.create({
      data: { organizationId, key: role, name: role, kind: "system" },
    });
    if (role === "owner")
      await owner.authorizationRolePermission.create({
        data: {
          roleId: authorizationRole.id,
          permissionKey: "organization:manage",
          scope: "organization",
        },
      });
    return { organizationId, spaceId, userId };
  }

  async function integration(actor: { organizationId: string; spaceId: string; userId: string }) {
    return runAsTenant(actor, () =>
      createOrganizationIntegration(prisma, actor, {
        organizationId: actor.organizationId,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: "mcp.credentials.example.test",
        name: "Shared MCP",
      }),
    );
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = withSecretPersistence(db.prisma, secrets);
  });

  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("credential fixture", async () => {
      const owner = asSystem(prisma);
      await owner.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await owner.user.deleteMany({ where: { id: { in: userIds } } });
    });
    await prisma.$disconnect();
    await db.pool.end();
    await secrets.close();
  });

  it("runs the OAuth and API key lifecycle without exposing the secret", async () => {
    const owner = await workspace("enterprise", "owner");
    const resource = await integration(owner);
    const notifications: string[] = [];
    const stop = secrets.onChange((ref) => notifications.push(ref));

    try {
      const pending = await runAsTenant(owner, () =>
        beginEnterpriseCredential({ prisma, secrets }, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          credentialType: "oauth",
        }),
      );
      expect(pending).toMatchObject({ status: "pending", version: 0 });
      expect(JSON.stringify(pending)).not.toMatch(/ciphertext|secret/i);

      const firstSecret = "fake-oauth-access-token-1";
      const active = await runAsTenant(owner, () =>
        completeEnterpriseCredential({ prisma, secrets }, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          credentialId: pending.id,
          secret: firstSecret,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      );
      expect(active).toMatchObject({ status: "active", version: 1 });
      expect(JSON.stringify(active)).not.toContain(firstSecret);
      expect(JSON.stringify(active)).not.toMatch(/ciphertext/i);

      const stored = await asSystem(prisma).organizationIntegrationCredential.findUniqueOrThrow({
        where: { id: pending.id },
      });
      expect(stored.ciphertext).toBeTruthy();
      expect(stored.ciphertext).not.toContain(firstSecret);
      await expect(secrets.load(stored.ciphertext!, { recordId: pending.id })).resolves.toBe(
        firstSecret,
      );

      const secondSecret = "fake-oauth-access-token-2";
      const rotated = await runAsTenant(owner, () =>
        rotateEnterpriseCredential({ prisma, secrets }, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          credentialId: pending.id,
          secret: secondSecret,
        }),
      );
      expect(rotated).toMatchObject({ status: "active", version: 2 });
      expect(rotated.rotatedAt).not.toBeNull();
      const rotatedRow = await asSystem(prisma).organizationIntegrationCredential.findUniqueOrThrow(
        {
          where: { id: pending.id },
        },
      );
      expect(rotatedRow.ciphertext).not.toBe(stored.ciphertext);
      await expect(secrets.load(rotatedRow.ciphertext!, { recordId: pending.id })).resolves.toBe(
        secondSecret,
      );
      // The replaced reference is announced, which is what evicts MCP sessions for it.
      expect(notifications).toContain(stored.ciphertext);

      const revoked = await runAsTenant(owner, () =>
        revokeEnterpriseCredential({ prisma, secrets }, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          credentialId: pending.id,
        }),
      );
      expect(revoked).toMatchObject({ status: "revoked", version: 2 });
      const revokedRow = await asSystem(prisma).organizationIntegrationCredential.findUniqueOrThrow(
        {
          where: { id: pending.id },
        },
      );
      expect(revokedRow.ciphertext).toBeNull();

      await runAsTenant(owner, async () => {
        await expect(
          listEnterpriseCredentials({ prisma, secrets }, owner, {
            organizationId: owner.organizationId,
            integrationId: resource.id,
          }),
        ).resolves.toEqual([revoked]);
      });

      const audit = await asSystem(prisma).auditEvent.findMany({
        where: { organizationId: owner.organizationId },
        orderBy: { createdAt: "asc" },
      });
      expect(audit.map((event) => event.action)).toEqual(
        expect.arrayContaining([
          "organization.integration.credential.begun",
          "organization.integration.credential.activated",
          "organization.integration.credential.rotated",
          "organization.integration.credential.revoked",
        ]),
      );
      expect(JSON.stringify(audit)).not.toContain(firstSecret);
      expect(JSON.stringify(audit)).not.toContain(secondSecret);
    } finally {
      stop();
    }
  });

  it("keeps credentials inside their organization and refuses non-managers", async () => {
    const owner = await workspace("enterprise", "owner");
    const other = await workspace("enterprise", "owner");
    const member = await workspace("enterprise", "member");
    const personal = await workspace("personal", "owner");
    const resource = await integration(owner);
    const pending = await runAsTenant(owner, () =>
      beginEnterpriseCredential({ prisma, secrets }, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        credentialType: "api_key",
      }),
    );

    await expect(
      runAsTenant(other, () =>
        listEnterpriseCredentials({ prisma, secrets }, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(other, () =>
        completeEnterpriseCredential({ prisma, secrets }, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          credentialId: pending.id,
          secret: "fake-cross-org-key",
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(member, () =>
        beginEnterpriseCredential({ prisma, secrets }, member, {
          organizationId: member.organizationId,
          integrationId: resource.id,
          credentialType: "api_key",
        }),
      ),
    ).rejects.toBeInstanceOf(ClientError);
    await expect(
      runAsTenant(personal, () =>
        beginEnterpriseCredential({ prisma, secrets }, personal, {
          organizationId: personal.organizationId,
          integrationId: resource.id,
          credentialType: "api_key",
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    await expect(
      runAsTenant(owner, () => prisma.organizationIntegrationCredential.findMany()),
    ).resolves.toMatchObject([{ id: pending.id }]);
    await expect(
      runAsTenant(other, () => prisma.organizationIntegrationCredential.findMany()),
    ).resolves.toEqual([]);
  });

  it("removes the secret it stored when the save is refused", async () => {
    const owner = await workspace("enterprise", "owner");
    const resource = await integration(owner);
    const pending = await runAsTenant(owner, () =>
      beginEnterpriseCredential({ prisma, secrets }, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        credentialType: "api_key",
      }),
    );
    const remove = vi.spyOn(secrets, "delete");
    try {
      await expect(
        runAsTenant(owner, () =>
          completeEnterpriseCredential({ prisma, secrets }, owner, {
            organizationId: owner.organizationId,
            integrationId: resource.id,
            credentialId: "credential-that-does-not-exist",
            secret: "fake-orphan-key",
          }),
        ),
      ).rejects.toMatchObject({ kind: "NOT_FOUND" });
      expect(remove).toHaveBeenCalledWith(expect.any(String), {
        recordId: "credential-that-does-not-exist",
      });
      const row = await asSystem(prisma).organizationIntegrationCredential.findUniqueOrThrow({
        where: { id: pending.id },
      });
      expect(row.ciphertext).toBeNull();
    } finally {
      remove.mockRestore();
    }
  });
});
