import { AgentBehaviorConfigV1Schema } from "@ella/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { drainUnscopedDatabaseAccess, runAsSystem, runAsTenant } from "../database/row-security.js";
import { readAgentDraft, readAgentRevision } from "./agent-config-repository.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const config = AgentBehaviorConfigV1Schema.parse({
  schemaVersion: 1,
  instructions: { system: "Be helpful" },
  model: { mode: "inherit" },
  capabilities: { builtinTools: [], skills: [], mcpServers: [] },
  memory: { mode: "disabled" },
  interaction: {},
  safety: { requestedPermissions: [] },
  metadata: { displayName: "Agent", description: "", tags: [] },
});

describePostgres("agent config repository isolation (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const organizationId = `agent-config-org-${suffix}`;
  const tenants = ["a", "b"].map((name) => ({
    name,
    userId: `agent-config-user-${name}-${suffix}`,
    spaceId: `agent-config-space-${name}-${suffix}`,
    botId: `agent-config-bot-${name}-${suffix}`,
    draftId: `agent-config-draft-${name}-${suffix}`,
    revisionId: `agent-config-revision-${name}-${suffix}`,
  }));
  const [a, b] = tenants as [(typeof tenants)[number], (typeof tenants)[number]];
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;
  let db: PrismaClient;

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    app = createDb(runtimeUrl!, { poolMax: 4 });
    db = app.prisma;
    await owner.prisma.organization.create({
      data: {
        id: organizationId,
        name: "Agent config",
        slug: organizationId,
        createdAt: new Date(),
      },
    });
    for (const tenant of tenants) {
      await owner.prisma.user.create({
        data: {
          id: tenant.userId,
          name: tenant.name,
          email: `${tenant.userId}@ella.test`,
          emailVerified: true,
        },
      });
      await owner.prisma.space.create({
        data: { id: tenant.spaceId, organizationId, name: tenant.name },
      });
      await owner.prisma.bot.create({
        data: {
          id: tenant.botId,
          spaceId: tenant.spaceId,
          userId: tenant.userId,
          name: tenant.name,
          color: "#000000",
        },
      });
      await runAsTenant(tenant, () =>
        db.botDraft.create({
          data: {
            id: tenant.draftId,
            spaceId: tenant.spaceId,
            botId: tenant.botId,
            updatedByUserId: tenant.userId,
            config,
          },
        }),
      );
      await runAsTenant(tenant, () =>
        db.botRevision.create({
          data: {
            id: tenant.revisionId,
            spaceId: tenant.spaceId,
            botId: tenant.botId,
            revisionNumber: 1,
            schemaVersion: 1,
            config,
            configDigest: "a".repeat(64),
            dependencySnapshot: [],
            validationReport: {
              status: "READY",
              total: 0,
              errorCount: 0,
              warningCount: 0,
              issues: [],
              checkedAt: "2026-11-30T00:00:00.000Z",
            },
            publishedByUserId: tenant.userId,
          },
        }),
      );
    }
    drainUnscopedDatabaseAccess();
  });

  afterAll(async () => {
    if (!owner) return;
    await owner.prisma.organization.deleteMany({ where: { id: organizationId } });
    await owner.prisma.user.deleteMany({ where: { id: { in: tenants.map((t) => t.userId) } } });
    drainUnscopedDatabaseAccess();
    for (const handle of [owner, app]) {
      await handle.prisma.$disconnect();
      await handle.pool.end();
    }
  });

  it("reads only the current tenant's draft and revision", async () => {
    await runAsTenant(a, async () => {
      expect((await readAgentDraft(db, a))?.id).toBe(a.draftId);
      expect((await readAgentRevision(db, { ...a, revisionId: a.revisionId }))?.id).toBe(
        a.revisionId,
      );
      expect(await readAgentDraft(db, b)).toBeNull();
      expect(await readAgentRevision(db, { ...b, revisionId: b.revisionId })).toBeNull();
    });
  });

  it("returns no rows without a tenant or system context", async () => {
    expect(await readAgentDraft(db, a)).toBeNull();
    expect(await readAgentRevision(db, { ...a, revisionId: a.revisionId })).toBeNull();
    expect(drainUnscopedDatabaseAccess()).toEqual(
      expect.arrayContaining([expect.stringContaining("BotDraft.findUnique")]),
    );
  });

  it("rejects a draft that points at another space's bot", async () => {
    await expect(
      runAsTenant(a, () =>
        db.botDraft.create({
          data: {
            spaceId: a.spaceId,
            botId: b.botId,
            updatedByUserId: a.userId,
            config,
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it("keeps published revision configuration immutable even for system work", async () => {
    await expect(
      runAsSystem("agent config immutability test", () =>
        db.botRevision.update({
          where: { id: a.revisionId },
          data: { config: { ...config, metadata: { ...config.metadata, displayName: "Changed" } } },
        }),
      ),
    ).rejects.toThrow("immutable");
  });
});
