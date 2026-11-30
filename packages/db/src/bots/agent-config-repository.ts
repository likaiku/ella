import type {
  AgentBehaviorConfigV1,
  AgentDependencySnapshot,
  CompileReport,
} from "@ella/contracts";
import {
  AgentBehaviorConfigV1Schema,
  AgentDependencySnapshotSchema,
  CompileReportSchema,
} from "@ella/contracts";
import { ClientError } from "@ella/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";
import { IsolationError } from "../database/scope.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";

export class AgentConfigConflictError extends ClientError {
  constructor(message = "The agent draft changed; reload it before saving") {
    super("CONFLICT", message);
    this.name = "AgentConfigConflictError";
  }
}

export interface AgentDraftView {
  id: string;
  spaceId: string;
  botId: string;
  updatedByUserId: string;
  revisionCounter: number;
  config: AgentBehaviorConfigV1;
  baseRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRevisionView {
  id: string;
  spaceId: string;
  botId: string;
  revisionNumber: number;
  schemaVersion: number;
  config: AgentBehaviorConfigV1;
  configDigest: string;
  dependencySnapshot: AgentDependencySnapshot | null;
  validationReport: CompileReport | null;
  changeSummary: string | null;
  publishedByUserId: string;
  publishedAt: string;
  status: string;
  createdAt: string;
}

type DraftRow = {
  id: string;
  spaceId: string;
  botId: string;
  updatedByUserId: string;
  revisionCounter: number;
  config: unknown;
  baseRevisionId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type RevisionRow = {
  id: string;
  spaceId: string;
  botId: string;
  revisionNumber: number;
  schemaVersion: number;
  config: unknown;
  configDigest: string;
  dependencySnapshot: unknown;
  validationReport: unknown;
  changeSummary: string | null;
  publishedByUserId: string;
  publishedAt: Date;
  status: string;
  createdAt: Date;
};

export async function readAgentDraft(
  prisma: PrismaClient,
  scope: { spaceId: string; botId: string },
): Promise<AgentDraftView | null> {
  const row = (await prisma.botDraft.findUnique({
    where: { botId: scope.botId },
  })) as DraftRow | null;
  if (!row) return null;
  if (row.spaceId !== scope.spaceId || row.botId !== scope.botId) throw new IsolationError();
  return mapDraft(row);
}

export async function initializeAgentDraft(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    botId: string;
    actorUserId: string;
    config: AgentBehaviorConfigV1;
    baseRevisionId?: string | null;
  },
): Promise<AgentDraftView> {
  const row = await prisma.botDraft.upsert({
    where: { botId: input.botId },
    create: {
      spaceId: input.spaceId,
      botId: input.botId,
      updatedByUserId: input.actorUserId,
      config: input.config,
      baseRevisionId: input.baseRevisionId ?? null,
    },
    update: {},
  });
  if (row.spaceId !== input.spaceId || row.botId !== input.botId) throw new IsolationError();
  return mapDraft(row as DraftRow);
}

export async function updateAgentDraft(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    botId: string;
    actorUserId: string;
    expectedRevisionCounter: number;
    config: AgentBehaviorConfigV1;
  },
): Promise<AgentDraftView> {
  const result = await prisma.botDraft.updateMany({
    where: {
      botId: input.botId,
      spaceId: input.spaceId,
      revisionCounter: input.expectedRevisionCounter,
    },
    data: {
      config: input.config,
      updatedByUserId: input.actorUserId,
      revisionCounter: { increment: 1 },
    },
  });
  if (result.count !== 1) throw new AgentConfigConflictError();
  const draft = await readAgentDraft(prisma, { spaceId: input.spaceId, botId: input.botId });
  if (!draft) throw new AgentConfigConflictError();
  return draft;
}

export async function listAgentRevisions(
  prisma: PrismaClient,
  scope: { spaceId: string; botId: string },
): Promise<AgentRevisionView[]> {
  const rows = (await prisma.botRevision.findMany({
    where: scope,
    orderBy: { revisionNumber: "desc" },
    take: 100,
  })) as RevisionRow[];
  return rows.map(mapRevision);
}

export async function readAgentRevision(
  prisma: PrismaClient,
  scope: { spaceId: string; botId: string; revisionId: string },
): Promise<AgentRevisionView | null> {
  const row = (await prisma.botRevision.findFirst({
    where: { id: scope.revisionId, botId: scope.botId, spaceId: scope.spaceId },
  })) as RevisionRow | null;
  if (!row) return null;
  if (row.spaceId !== scope.spaceId || row.botId !== scope.botId || row.id !== scope.revisionId) {
    throw new IsolationError();
  }
  return mapRevision(row);
}

export async function readAgentRevisionOperation(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    botId: string;
    actorUserId: string;
    requestKey: string;
    operation?: "publish" | "rollback";
  },
): Promise<AgentRevisionView | null> {
  const operation = await prisma.botRevisionOperation.findUnique({
    where: { botId_requestKey: { botId: input.botId, requestKey: input.requestKey } },
  });
  if (!operation) return null;
  assertReusableOperation(operation, input, input.operation ?? "publish");
  const revision = await readAgentRevision(prisma, {
    ...input,
    revisionId: operation.revisionId,
  });
  if (!revision) throw new AgentConfigConflictError("The agent revision was not found");
  return revision;
}

export interface PublishAgentRevisionInput {
  spaceId: string;
  botId: string;
  actorUserId: string;
  expectedRevisionCounter: number;
  config: AgentBehaviorConfigV1;
  configDigest: string;
  dependencySnapshot: AgentDependencySnapshot;
  validationReport: CompileReport;
  changeSummary?: string | null;
  requestKey: string;
}

export async function publishAgentRevision(
  prisma: PrismaClient,
  input: PublishAgentRevisionInput,
): Promise<AgentRevisionView> {
  if (input.validationReport.status === "BLOCKED")
    throw new AgentConfigConflictError("A blocked agent configuration cannot be published");
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockBot(tx, input.spaceId, input.botId);
      const existing = await findReusableOperation(tx, input, "publish");
      if (existing) return readRevisionInTransaction(tx, input, existing.revisionId);
      const bot = await tx.bot.findUnique({ where: { id: input.botId } });
      if (!bot || bot.spaceId !== input.spaceId) throw new IsolationError();
      const draft = await tx.botDraft.findUnique({ where: { botId: input.botId } });
      if (!draft || draft.spaceId !== input.spaceId) throw new AgentConfigConflictError();
      if (draft.revisionCounter !== input.expectedRevisionCounter)
        throw new AgentConfigConflictError();
      const maximum = await tx.botRevision.aggregate({
        where: { botId: input.botId, spaceId: input.spaceId },
        _max: { revisionNumber: true },
      });
      const row = await tx.botRevision.create({
        data: {
          spaceId: input.spaceId,
          botId: input.botId,
          revisionNumber: (maximum._max.revisionNumber ?? 0) + 1,
          schemaVersion: input.config.schemaVersion,
          config: input.config,
          configDigest: input.configDigest,
          dependencySnapshot: input.dependencySnapshot as Prisma.InputJsonValue,
          validationReport: input.validationReport,
          changeSummary: input.changeSummary ?? null,
          publishedByUserId: input.actorUserId,
        },
      });
      await tx.bot.update({
        where: { id: input.botId },
        data: { publishedRevisionId: row.id, publishedAt: row.publishedAt },
      });
      const updated = await tx.botDraft.updateMany({
        where: {
          botId: input.botId,
          spaceId: input.spaceId,
          revisionCounter: input.expectedRevisionCounter,
        },
        data: {
          baseRevisionId: row.id,
          updatedByUserId: input.actorUserId,
          revisionCounter: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new AgentConfigConflictError();
      await tx.botRevisionOperation.create({
        data: {
          spaceId: input.spaceId,
          botId: input.botId,
          revisionId: row.id,
          operation: "publish",
          actorUserId: input.actorUserId,
          requestKey: input.requestKey,
        },
      });
      await recordAuditEventInTransaction(tx, {
        action: "bot.revision.published",
        actor: { type: "user", id: input.actorUserId },
        spaceId: input.spaceId,
        target: { type: "bot", id: input.botId },
        metadata: { revisionId: row.id, revisionNumber: row.revisionNumber },
      });
      return mapRevision(row as RevisionRow);
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
}

export async function rollbackAgentRevision(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    botId: string;
    actorUserId: string;
    revisionId: string;
    requestKey: string;
  },
): Promise<AgentRevisionView> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockBot(tx, input.spaceId, input.botId);
      const existing = await findReusableOperation(tx, input, "rollback");
      if (existing) return readRevisionInTransaction(tx, input, existing.revisionId);
      const revision = await readRevisionInTransaction(tx, input, input.revisionId);
      await tx.bot.update({
        where: { id: input.botId },
        data: { publishedRevisionId: revision.id, publishedAt: new Date() },
      });
      await tx.botRevisionOperation.create({
        data: {
          spaceId: input.spaceId,
          botId: input.botId,
          revisionId: revision.id,
          operation: "rollback",
          actorUserId: input.actorUserId,
          requestKey: input.requestKey,
        },
      });
      await recordAuditEventInTransaction(tx, {
        action: "bot.revision.rolled_back",
        actor: { type: "user", id: input.actorUserId },
        spaceId: input.spaceId,
        target: { type: "bot", id: input.botId },
        metadata: { revisionId: revision.id, revisionNumber: revision.revisionNumber },
      });
      return revision;
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
}

async function lockBot(
  tx: Prisma.TransactionClient,
  spaceId: string,
  botId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "bots"
    WHERE "id" = ${botId} AND "spaceId" = ${spaceId}
    FOR UPDATE
  `;
}

async function findReusableOperation(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; botId: string; actorUserId: string; requestKey: string },
  operation: "publish" | "rollback",
): Promise<{ revisionId: string } | null> {
  const existing = await tx.botRevisionOperation.findUnique({
    where: { botId_requestKey: { botId: input.botId, requestKey: input.requestKey } },
  });
  if (!existing) return null;
  assertReusableOperation(existing, input, operation);
  return existing;
}

function assertReusableOperation(
  existing: { spaceId: string; operation: string; actorUserId: string },
  input: { spaceId: string; botId: string; actorUserId: string; requestKey: string },
  operation: "publish" | "rollback",
): void {
  if (
    existing.spaceId !== input.spaceId ||
    existing.operation !== operation ||
    existing.actorUserId !== input.actorUserId
  ) {
    throw new AgentConfigConflictError("The agent revision request key was already used");
  }
}

async function readRevisionInTransaction(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; botId: string },
  revisionId: string,
): Promise<AgentRevisionView> {
  const row = (await tx.botRevision.findFirst({
    where: { id: revisionId, botId: input.botId, spaceId: input.spaceId },
  })) as RevisionRow | null;
  if (!row) throw new AgentConfigConflictError("The agent revision was not found");
  return mapRevision(row);
}

function mapDraft(row: DraftRow): AgentDraftView {
  return {
    id: row.id,
    spaceId: row.spaceId,
    botId: row.botId,
    updatedByUserId: row.updatedByUserId,
    revisionCounter: row.revisionCounter,
    config: readJsonColumn(
      AgentBehaviorConfigV1Schema,
      row.config,
      {
        table: "bot_drafts",
        column: "config",
        id: row.id,
      },
      "reject",
    ),
    baseRevisionId: row.baseRevisionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRevision(row: RevisionRow): AgentRevisionView {
  return {
    id: row.id,
    spaceId: row.spaceId,
    botId: row.botId,
    revisionNumber: row.revisionNumber,
    schemaVersion: row.schemaVersion,
    config: readJsonColumn(
      AgentBehaviorConfigV1Schema,
      row.config,
      {
        table: "bot_revisions",
        column: "config",
        id: row.id,
      },
      "reject",
    ),
    configDigest: row.configDigest,
    dependencySnapshot:
      row.dependencySnapshot === null
        ? null
        : readJsonColumn(
            AgentDependencySnapshotSchema,
            row.dependencySnapshot,
            {
              table: "bot_revisions",
              column: "dependencySnapshot",
              id: row.id,
            },
            "reject",
          ),
    validationReport:
      row.validationReport === null
        ? null
        : readJsonColumn(
            CompileReportSchema,
            row.validationReport,
            {
              table: "bot_revisions",
              column: "validationReport",
              id: row.id,
            },
            "reject",
          ),
    changeSummary: row.changeSummary,
    publishedByUserId: row.publishedByUserId,
    publishedAt: row.publishedAt.toISOString(),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}
