import { AgentBehaviorConfigV1Schema, CompileReportSchema } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";
import { JsonColumnMismatchError } from "../database/json-column.js";
import {
  AgentConfigConflictError,
  initializeAgentDraft,
  publishAgentRevision,
  readAgentDraft,
  readAgentRevision,
  readAgentRevisionOperation,
  rollbackAgentRevision,
  updateAgentDraft,
} from "./agent-config-repository.js";

vi.mock("../account/audit-events.js", () => ({
  recordAuditEventInTransaction: vi.fn(async () => undefined),
}));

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

const report = CompileReportSchema.parse({
  status: "READY",
  total: 0,
  errorCount: 0,
  warningCount: 0,
  issues: [],
  checkedAt: "2026-11-30T00:00:00.000Z",
});

function draftRow() {
  return {
    id: "draft_1",
    spaceId: "space_1",
    botId: "bot_1",
    updatedByUserId: "user_1",
    revisionCounter: 2,
    config,
    baseRevisionId: null,
    createdAt: new Date("2026-11-30T00:00:00.000Z"),
    updatedAt: new Date("2026-11-30T00:00:00.000Z"),
  };
}

describe("agent config repository", () => {
  it("reads draft JSON through the v1 schema", async () => {
    const findUnique = vi.fn().mockResolvedValue(draftRow());
    const prisma = { botDraft: { findUnique } } as unknown as PrismaClient;

    const draft = await readAgentDraft(prisma, { spaceId: "space_1", botId: "bot_1" });

    expect(draft?.config).toEqual(config);
  });

  it("rejects a draft row with an invalid stored config", async () => {
    const prisma = {
      botDraft: { findUnique: vi.fn().mockResolvedValue({ ...draftRow(), config: { bad: true } }) },
    } as unknown as PrismaClient;

    await expect(
      readAgentDraft(prisma, { spaceId: "space_1", botId: "bot_1" }),
    ).rejects.toBeInstanceOf(JsonColumnMismatchError);
  });

  it("reads revision config and validation report through their schemas", async () => {
    const prisma = {
      botRevision: {
        findFirst: vi.fn().mockResolvedValue({
          id: "revision_1",
          spaceId: "space_1",
          botId: "bot_1",
          revisionNumber: 1,
          schemaVersion: 1,
          config,
          configDigest: "a".repeat(64),
          dependencySnapshot: [],
          validationReport: report,
          changeSummary: null,
          publishedByUserId: "user_1",
          publishedAt: new Date("2026-11-30T00:00:00.000Z"),
          status: "published",
          createdAt: new Date("2026-11-30T00:00:00.000Z"),
        }),
      },
    } as unknown as PrismaClient;

    const revision = await readAgentRevision(prisma, {
      spaceId: "space_1",
      botId: "bot_1",
      revisionId: "revision_1",
    });

    expect(revision?.config).toEqual(config);
    expect(revision?.validationReport).toEqual(report);
  });

  it("turns a stale draft counter into a conflict", async () => {
    const prisma = {
      botDraft: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as unknown as PrismaClient;

    await expect(
      updateAgentDraft(prisma, {
        spaceId: "space_1",
        botId: "bot_1",
        actorUserId: "user_1",
        expectedRevisionCounter: 1,
        config,
      }),
    ).rejects.toBeInstanceOf(AgentConfigConflictError);
  });

  it("initializes a draft without replacing later edits", async () => {
    const upsert = vi.fn().mockResolvedValue(draftRow());
    const prisma = { botDraft: { upsert } } as unknown as PrismaClient;

    await initializeAgentDraft(prisma, {
      spaceId: "space_1",
      botId: "bot_1",
      actorUserId: "user_1",
      config,
      baseRevisionId: "revision_1",
    });

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { botId: "bot_1" },
        create: expect.objectContaining({
          spaceId: "space_1",
          config,
          baseRevisionId: "revision_1",
        }),
        update: {},
      }),
    );
  });

  it("publishes an immutable revision and advances the bot pointer atomically", async () => {
    const revision = {
      id: "revision_1",
      spaceId: "space_1",
      botId: "bot_1",
      revisionNumber: 1,
      schemaVersion: 1,
      config,
      configDigest: "a".repeat(64),
      dependencySnapshot: [],
      validationReport: report,
      changeSummary: "Initial",
      publishedByUserId: "user_1",
      publishedAt: new Date("2026-11-30T00:00:00.000Z"),
      status: "published",
      createdAt: new Date("2026-11-30T00:00:00.000Z"),
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      bot: {
        findUnique: vi.fn().mockResolvedValue({ id: "bot_1", spaceId: "space_1" }),
        update: vi.fn().mockResolvedValue({}),
      },
      botRevisionOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
      botRevision: {
        aggregate: vi.fn().mockResolvedValue({ _max: { revisionNumber: 0 } }),
        create: vi.fn().mockResolvedValue(revision),
      },
      botDraft: {
        findUnique: vi.fn().mockResolvedValue({ ...draftRow(), revisionCounter: 2 }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = { $transaction: vi.fn(async (work) => work(tx)) } as unknown as PrismaClient;

    const published = await publishAgentRevision(prisma, {
      spaceId: "space_1",
      botId: "bot_1",
      actorUserId: "user_1",
      expectedRevisionCounter: 2,
      config,
      configDigest: "a".repeat(64),
      dependencySnapshot: [],
      validationReport: report,
      changeSummary: "Initial",
      requestKey: "publish-1",
    });

    expect(published.id).toBe("revision_1");
    expect(tx.botRevision.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ revisionNumber: 1, config }) }),
    );
    expect(tx.bot.update).toHaveBeenCalledWith({
      where: { id: "bot_1" },
      data: { publishedRevisionId: "revision_1", publishedAt: revision.publishedAt },
    });
    expect(recordAuditEventInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "bot.revision.published" }),
    );
  });

  it("reuses a publish request without creating another revision", async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      botRevisionOperation: {
        findUnique: vi.fn().mockResolvedValue({
          revisionId: "revision_1",
          spaceId: "space_1",
          operation: "publish",
          actorUserId: "user_1",
        }),
      },
      botRevision: {
        findFirst: vi.fn().mockResolvedValue({
          id: "revision_1",
          spaceId: "space_1",
          botId: "bot_1",
          revisionNumber: 1,
          schemaVersion: 1,
          config,
          configDigest: "a".repeat(64),
          dependencySnapshot: [],
          validationReport: report,
          changeSummary: null,
          publishedByUserId: "user_1",
          publishedAt: new Date(),
          status: "published",
          createdAt: new Date(),
        }),
        create: vi.fn(),
      },
    };
    const prisma = { $transaction: vi.fn(async (work) => work(tx)) } as unknown as PrismaClient;

    await expect(
      publishAgentRevision(prisma, {
        spaceId: "space_1",
        botId: "bot_1",
        actorUserId: "user_1",
        expectedRevisionCounter: 2,
        config,
        configDigest: "a".repeat(64),
        dependencySnapshot: [],
        validationReport: report,
        requestKey: "publish-1",
      }),
    ).resolves.toMatchObject({ id: "revision_1" });
    expect(tx.botRevision.create).not.toHaveBeenCalled();
  });

  it("does not reuse another actor's publish operation", async () => {
    const findFirst = vi.fn();
    const prisma = {
      botRevisionOperation: {
        findUnique: vi.fn().mockResolvedValue({
          revisionId: "revision_1",
          spaceId: "space_1",
          operation: "publish",
          actorUserId: "user_other",
        }),
      },
      botRevision: { findFirst },
    } as unknown as PrismaClient;

    await expect(
      readAgentRevisionOperation(prisma, {
        spaceId: "space_1",
        botId: "bot_1",
        actorUserId: "user_1",
        requestKey: "publish-1",
      }),
    ).rejects.toBeInstanceOf(AgentConfigConflictError);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rolls back only to a revision belonging to the same bot", async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      bot: {
        findUnique: vi.fn().mockResolvedValue({ id: "bot_1", spaceId: "space_1" }),
        update: vi.fn().mockResolvedValue({}),
      },
      botRevisionOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
      botRevision: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    };
    const prisma = { $transaction: vi.fn(async (work) => work(tx)) } as unknown as PrismaClient;

    await expect(
      rollbackAgentRevision(prisma, {
        spaceId: "space_1",
        botId: "bot_1",
        actorUserId: "user_1",
        revisionId: "revision_other",
        requestKey: "rollback-1",
      }),
    ).rejects.toBeInstanceOf(AgentConfigConflictError);
    expect(tx.bot.update).not.toHaveBeenCalled();
  });
});
