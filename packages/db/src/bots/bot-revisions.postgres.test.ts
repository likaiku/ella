import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { runAsSystem, runAsTenant } from "../database/row-security.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Tenant = {
  name: string;
  userId: string;
  spaceId: string;
  botId: string;
  otherBotId: string;
  draftId: string;
};

const publishedAt = new Date("2026-12-01T00:00:00.000Z");

describePostgres("bot revision persistence (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const organizationId = `revision-org-${suffix}`;
  const tenants = ["a", "b"].map((name) => ({
    name,
    userId: `revision-user-${name}-${suffix}`,
    spaceId: `revision-space-${name}-${suffix}`,
    botId: `revision-bot-${name}-${suffix}`,
    otherBotId: `revision-other-bot-${name}-${suffix}`,
    draftId: `revision-draft-${name}-${suffix}`,
  })) as [Tenant, Tenant];
  const [a, b] = tenants;
  let handle: ReturnType<typeof createDb>;
  let db: PrismaClient;

  const system = <T>(fn: () => Promise<T>) => runAsSystem("bot revision persistence test", fn);

  async function insertRevision(
    id: string,
    tenant: Tenant,
    options: { botId?: string; spaceId?: string; revisionNumber?: number } = {},
  ) {
    const botId = options.botId ?? tenant.botId;
    const spaceId = options.spaceId ?? tenant.spaceId;
    const revisionNumber = options.revisionNumber ?? 1;
    return db.$executeRaw`
      INSERT INTO bot_revisions (
        "id", "spaceId", "botId", "revisionNumber", "configSchemaVersion",
        "config", "configDigest", "dependencyDigest", "displaySnapshot",
        "changeSummary", "sourceDraftId", "compatibilityReport", "createdByUserId", "publishedAt"
      ) VALUES (
        ${id}, ${spaceId}, ${botId}, ${revisionNumber}, '1',
        ${JSON.stringify({ schemaVersion: 1, instructions: `config-${id}` })}::jsonb,
        ${`digest-${id}`}, ${`dependencies-${id}`},
        ${JSON.stringify({ name: `display-${id}` })}::jsonb,
        ${`summary-${id}`}, ${tenant.draftId},
        ${JSON.stringify({ status: "ok", issues: [] })}::jsonb,
        ${tenant.userId}, ${publishedAt}
      )`;
  }

  async function insertOperation(
    id: string,
    tenant: Tenant,
    options: {
      botId?: string;
      spaceId?: string;
      actorUserId?: string;
      action?: string;
      idempotencyKey?: string;
      requestHash?: string;
    } = {},
  ) {
    return db.$executeRaw`
      INSERT INTO bot_revision_operations (
        "id", "spaceId", "botId", "actorUserId", "action",
        "idempotencyKey", "requestHash", "result"
      ) VALUES (
        ${id}, ${options.spaceId ?? tenant.spaceId}, ${options.botId ?? tenant.botId},
        ${options.actorUserId ?? tenant.userId}, ${options.action ?? "PUBLISH"},
        ${options.idempotencyKey ?? id}, ${options.requestHash ?? `hash-${id}`},
        ${JSON.stringify({ revisionId: `result-${id}` })}::jsonb
      )`;
  }

  beforeAll(async () => {
    handle = createDb(runtimeUrl!);
    db = handle.prisma;
    await system(async () => {
      await db.organization.create({
        data: {
          id: organizationId,
          name: "Revisions",
          slug: organizationId,
          createdAt: new Date(),
        },
      });
      for (const tenant of tenants) {
        await db.user.create({
          data: {
            id: tenant.userId,
            name: tenant.name,
            email: `${tenant.userId}@ella.test`,
            emailVerified: true,
          },
        });
        await db.space.create({
          data: { id: tenant.spaceId, organizationId, name: tenant.name },
        });
        for (const botId of [tenant.botId, tenant.otherBotId]) {
          await db.bot.create({
            data: {
              id: botId,
              spaceId: tenant.spaceId,
              userId: tenant.userId,
              name: botId,
              color: "#000",
            },
          });
        }
        await db.botDraft.create({
          data: {
            id: tenant.draftId,
            spaceId: tenant.spaceId,
            botId: tenant.botId,
            configSchemaVersion: "1",
            config: { schemaVersion: 1 },
            configDigest: `draft-${tenant.name}`,
            compatibilityReport: { status: "ok", issues: [] },
            createdByUserId: tenant.userId,
            updatedByUserId: tenant.userId,
          },
        });
      }
    });
  });

  afterAll(async () => {
    if (!handle) return;
    await system(async () => {
      await db.$executeRaw`
        UPDATE bots SET "publishedRevisionId" = NULL
        WHERE "spaceId" IN (${a.spaceId}, ${b.spaceId})`;
      await db.$executeRaw`
        UPDATE bot_drafts SET "baseRevisionId" = NULL
        WHERE "spaceId" IN (${a.spaceId}, ${b.spaceId})`;
      await db.organization.deleteMany({ where: { id: organizationId } });
      await db.user.deleteMany({ where: { id: { in: tenants.map((tenant) => tenant.userId) } } });
    });
    await db.$disconnect();
    await handle.pool.end();
  });

  it("inserts a revision before switching the published pointer and draft base", async () => {
    const id = `revision-published-${suffix}`;
    await runAsTenant(a, async () => {
      await insertRevision(id, a);
      expect(
        await db.$executeRaw`
          UPDATE bots SET "publishedRevisionId" = ${id}, "publishedAt" = ${publishedAt}
          WHERE "id" = ${a.botId} AND "spaceId" = ${a.spaceId}`,
      ).toBe(1);
      expect(
        await db.$executeRaw`
          UPDATE bot_drafts SET "baseRevisionId" = ${id} WHERE "id" = ${a.draftId}`,
      ).toBe(1);
    });

    const rows = await system(
      () =>
        db.$queryRaw<
          Array<{
            status: string;
            config: unknown;
            configDigest: string;
            dependencyDigest: string;
            displaySnapshot: unknown;
            changeSummary: string;
            sourceDraftId: string;
            compatibilityReport: unknown;
            createdByUserId: string;
            createdAt: Date;
            publishedAt: Date;
            publishedRevisionId: string;
            botPublishedAt: Date;
            baseRevisionId: string;
          }>
        >`
        SELECT r."status", r."config", r."configDigest", r."dependencyDigest",
          r."displaySnapshot", r."changeSummary", r."sourceDraftId", r."compatibilityReport",
          r."createdByUserId", r."createdAt", r."publishedAt",
          b."publishedRevisionId", b."publishedAt" AS "botPublishedAt", d."baseRevisionId"
        FROM bot_revisions r
        JOIN bots b ON b."id" = r."botId" AND b."spaceId" = r."spaceId"
        JOIN bot_drafts d ON d."id" = r."sourceDraftId"
        WHERE r."id" = ${id}`,
    );
    expect(rows).toEqual([
      {
        status: "PUBLISHED",
        config: { schemaVersion: 1, instructions: `config-${id}` },
        configDigest: `digest-${id}`,
        dependencyDigest: `dependencies-${id}`,
        displaySnapshot: { name: `display-${id}` },
        changeSummary: `summary-${id}`,
        sourceDraftId: a.draftId,
        compatibilityReport: { status: "ok", issues: [] },
        createdByUserId: a.userId,
        createdAt: expect.any(Date),
        publishedAt,
        publishedRevisionId: id,
        botPublishedAt: publishedAt,
        baseRevisionId: id,
      },
    ]);
  });

  it("rejects a published pointer to another bot in the same space", async () => {
    const id = `revision-cross-bot-pointer-${suffix}`;
    await system(() => insertRevision(id, a, { botId: a.otherBotId, revisionNumber: 2 }));
    await expect(
      system(
        () => db.$executeRaw`
          UPDATE bots SET "publishedRevisionId" = ${id}
          WHERE "id" = ${a.botId} AND "spaceId" = ${a.spaceId}`,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it("rejects a draft base revision belonging to another bot in the same space", async () => {
    const id = `revision-cross-bot-base-${suffix}`;
    await system(() => insertRevision(id, a, { botId: a.otherBotId, revisionNumber: 3 }));
    await expect(
      system(
        () => db.$executeRaw`
          UPDATE bot_drafts SET "baseRevisionId" = ${id} WHERE "id" = ${a.draftId}`,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it("rejects cross-space bot, pointer, and draft references", async () => {
    const id = `revision-cross-space-${suffix}`;
    await system(() => insertRevision(id, b));
    await expect(
      system(
        () => db.$executeRaw`
          UPDATE bots SET "publishedRevisionId" = ${id}
          WHERE "id" = ${a.botId} AND "spaceId" = ${a.spaceId}`,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
    await expect(
      system(
        () => db.$executeRaw`
          UPDATE bot_drafts SET "baseRevisionId" = ${id} WHERE "id" = ${a.draftId}`,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
    await expect(
      system(() =>
        insertRevision(`revision-forged-space-${suffix}`, a, {
          spaceId: b.spaceId,
          revisionNumber: 4,
        }),
      ),
    ).rejects.toThrow(/foreign key constraint/i);
    await expect(
      system(() =>
        insertOperation(`revision-operation-forged-space-${suffix}`, a, { spaceId: b.spaceId }),
      ),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it("allows status-only updates and rejects changes to every other revision column", async () => {
    const id = `revision-immutable-${suffix}`;
    await system(() => insertRevision(id, a, { revisionNumber: 10 }));
    const updates = [
      "\"id\" = 'changed'",
      `"spaceId" = '${b.spaceId}'`,
      `"botId" = '${a.otherBotId}'`,
      '"revisionNumber" = 11',
      "\"configSchemaVersion\" = '2'",
      '"config" = \'{"schemaVersion":2}\'::jsonb',
      "\"configDigest\" = 'changed'",
      '"dependencyDigest" = NULL',
      '"displaySnapshot" = NULL',
      '"changeSummary" = NULL',
      '"sourceDraftId" = NULL',
      '"compatibilityReport" = \'{"status":"blocked","issues":[]}\'::jsonb',
      "\"createdByUserId\" = 'changed'",
      "\"createdAt\" = TIMESTAMP '2000-01-01 00:00:00'",
      '"publishedAt" = NULL',
    ];
    for (const update of updates) {
      await expect(
        system(() =>
          db.$executeRawUnsafe(`UPDATE bot_revisions SET ${update} WHERE "id" = $1`, id),
        ),
        update,
      ).rejects.toThrow(/only status may be updated/i);
    }
    expect(
      await system(
        () => db.$executeRaw`UPDATE bot_revisions SET "status" = 'RETIRED' WHERE "id" = ${id}`,
      ),
    ).toBe(1);
    const rows = await system(
      () =>
        db.$queryRaw<Array<{ status: string; configDigest: string; publishedAt: Date }>>`
        SELECT "status", "configDigest", "publishedAt" FROM bot_revisions WHERE "id" = ${id}`,
    );
    expect(rows).toEqual([{ status: "RETIRED", configDigest: `digest-${id}`, publishedAt }]);
  });

  it("enforces revision status, positive numbers, and per-bot numbering", async () => {
    const id = `revision-unique-${suffix}`;
    await system(() => insertRevision(id, a, { revisionNumber: 20 }));
    await expect(
      system(() =>
        insertRevision(`revision-unique-duplicate-${suffix}`, a, { revisionNumber: 20 }),
      ),
    ).rejects.toThrow(/unique constraint/i);
    await system(() =>
      insertRevision(`revision-other-bot-same-number-${suffix}`, a, {
        botId: a.otherBotId,
        revisionNumber: 20,
      }),
    );
    await expect(
      system(() => insertRevision(`revision-zero-${suffix}`, a, { revisionNumber: 0 })),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      system(
        () => db.$executeRaw`UPDATE bot_revisions SET "status" = 'UNKNOWN' WHERE "id" = ${id}`,
      ),
    ).rejects.toThrow(/check constraint/i);
  });

  it("enforces operation actions and the narrow idempotency key", async () => {
    const id = `revision-operation-${suffix}`;
    const idempotencyKey = `publish-once-${suffix}`;
    await runAsTenant(a, () => insertOperation(id, a, { idempotencyKey }));
    await expect(
      runAsTenant(a, () =>
        insertOperation(`revision-operation-duplicate-${suffix}`, a, { idempotencyKey }),
      ),
    ).rejects.toThrow(/unique constraint/i);
    await runAsTenant(a, () =>
      insertOperation(`revision-operation-rollback-${suffix}`, a, {
        action: "ROLLBACK",
        idempotencyKey,
      }),
    );
    await expect(
      runAsTenant(a, () =>
        insertOperation(`revision-operation-invalid-${suffix}`, a, { action: "EDIT" }),
      ),
    ).rejects.toThrow(/check constraint/i);
    const rows = await system(
      () =>
        db.$queryRaw<Array<{ result: unknown; createdAt: Date }>>`
        SELECT "result", "createdAt" FROM bot_revision_operations WHERE "id" = ${id}`,
    );
    expect(rows).toEqual([{ result: { revisionId: `result-${id}` }, createdAt: expect.any(Date) }]);
  });

  it("applies the tenant, missing-context, and system RLS matrix to both new models", async () => {
    const models = [
      {
        table: "bot_revisions",
        insert: (id: string, tenant: Tenant) => insertRevision(id, tenant, { revisionNumber: 60 }),
        update: 'UPDATE bot_revisions SET "status" = \'RETIRED\' WHERE "id" = $1',
      },
      {
        table: "bot_revision_operations",
        insert: (id: string, tenant: Tenant) => insertOperation(id, tenant),
        update: 'UPDATE bot_revision_operations SET "result" = \'{}\'::jsonb WHERE "id" = $1',
      },
    ];
    for (const model of models) {
      const aId = `${model.table}-rls-a-${suffix}`;
      const bId = `${model.table}-rls-b-${suffix}`;
      await runAsTenant(a, () => model.insert(aId, a));
      await system(() => model.insert(bId, b));
      const visible = () =>
        db.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT "id" FROM ${model.table} WHERE "id" IN ($1, $2) ORDER BY "id"`,
          aId,
          bId,
        );
      expect(await visible(), model.table).toEqual([]);
      expect(await runAsTenant(a, visible), model.table).toEqual([{ id: aId }]);
      expect(await runAsTenant(b, visible), model.table).toEqual([{ id: bId }]);
      expect(await system(visible), model.table).toEqual(
        [{ id: aId }, { id: bId }].sort((x, y) => x.id.localeCompare(y.id)),
      );

      await expect(model.insert(`${aId}-no-context`, a), model.table).rejects.toThrow(
        /row-level security/i,
      );
      await expect(
        runAsTenant(b, () => model.insert(`${aId}-cross-write`, a)),
        model.table,
      ).rejects.toThrow(/row-level security/i);
      expect(await runAsTenant(b, () => db.$executeRawUnsafe(model.update, aId)), model.table).toBe(
        0,
      );
      expect(
        await runAsTenant(b, () =>
          db.$executeRawUnsafe(`DELETE FROM ${model.table} WHERE "id" = $1`, aId),
        ),
        model.table,
      ).toBe(0);
    }
  });
});
