import type {
  Actor,
  AgentBehaviorConfigV1,
  AgentConfigCompatibilityReport,
  AuthorizationPermissionKey,
  BotDraft,
  BotDraftGetInput,
  BotDraftInitializeInput,
  BotDraftResetInput,
  BotPublishInput,
  BotPublishResult,
  BotRevision,
  BotRevisionGetInput,
  BotRevisionsListInput,
  BotRollbackInput,
  BotRollbackResult,
} from "@ella/contracts";
import {
  AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION,
  AgentBehaviorConfigV1Schema,
  AgentConfigCompatibilityReportSchema,
  AgentConfigValidationError,
  AgentSkillSourceSchema,
  BotDraftSchema,
  BotRevisionSchema,
  mapLegacyBotToBehaviorConfig,
  parseAgentBehaviorConfig,
  reviewAgentBehaviorConfig,
} from "@ella/contracts";
import { ClientError, evaluateAuthorization } from "@ella/core";
import { agentBehaviorConfigDigest } from "@ella/core/node/agent-behavior-config";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  JsonColumnMismatchError,
  readJsonColumn,
  reportJsonColumnOnce,
} from "../database/json-column.js";
import { IsolationError } from "../database/scope.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { availableInSpace } from "../spaces/availability.js";
import type {
  BotRevisionOperationAction,
  BotRevisionOperationResult,
} from "./bot-revision-operations.js";
import {
  botRevisionRequestHash,
  readBotRevisionOperationResult,
} from "./bot-revision-operations.js";
import { preflightBotRevision } from "./bot-revision-preflight.js";

const botSelection = {
  id: true,
  spaceId: true,
  userId: true,
  name: true,
  description: true,
  instructions: true,
  archivedAt: true,
  publishedRevisionId: true,
  modelProvider: true,
  modelId: true,
  thinkingLevel: true,
  disabledBuiltinTools: true,
  computerId: true,
  memoryScope: true,
  voiceId: true,
  autoSpeak: true,
  notifyOnFinish: true,
  teamChatAmbientEnabled: true,
  teamChatRules: true,
  crossSpaceCommunication: true,
  dailyCheckIns: true,
  fleetManagement: true,
  replyMode: true,
  webhookSecretId: true,
  space: { select: { organizationId: true } },
} satisfies Prisma.BotSelect;

type Db = PrismaClient | Prisma.TransactionClient;
type ScopedBot = Prisma.BotGetPayload<{ select: typeof botSelection }>;
type DraftRow = Prisma.BotDraftGetPayload<object>;
type RevisionRow = Prisma.BotRevisionGetPayload<object>;
type OperationRow = Prisma.BotRevisionOperationGetPayload<object>;
type DraftAction =
  | "bot:draft:read"
  | "bot:draft:write"
  | "bot:revision:read"
  | "bot:publish"
  | "bot:rollback";
type BotRevisionOperationResultDto = BotPublishResult | BotRollbackResult;

type DraftSource = {
  config: AgentBehaviorConfigV1;
  report: AgentConfigCompatibilityReport;
  baseRevisionId: string | null;
};

export class BotDraftError extends ClientError {
  constructor(
    kind: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
    message: string,
    code: string = kind,
    options?: ErrorOptions,
  ) {
    super(kind, message, code, options);
    this.name = "BotDraftError";
  }
}

async function loadAuthorizedBot(
  db: Db,
  actor: Actor,
  botId: string,
  action: DraftAction,
): Promise<ScopedBot> {
  const bot = await db.bot.findFirst({
    where: { id: botId, spaceId: actor.spaceId },
    select: botSelection,
  });
  if (!bot) throw new IsolationError();
  const subject = await resolveAuthorizationContext(db, {
    userId: actor.userId,
    workspaceId: actor.spaceId,
    organizationId: bot.space.organizationId,
  });
  const decision = subject
    ? evaluateAuthorization(subject, {
        action: action satisfies AuthorizationPermissionKey,
        resource: {
          type: "bot",
          id: bot.id,
          organizationId: bot.space.organizationId,
          spaceId: bot.spaceId,
          ownerUserId: bot.userId,
        },
      })
    : null;
  if (!decision?.allowed) {
    throw new BotDraftError(
      "FORBIDDEN",
      "You cannot access this bot draft",
      "AUTHORIZATION_DENIED",
    );
  }
  return bot;
}

function refuseArchived(bot: ScopedBot): void {
  if (bot.archivedAt) {
    throw new BotDraftError("CONFLICT", "An archived bot draft cannot be changed", "BOT_ARCHIVED");
  }
}

function requireRevisionCounter(value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new BotDraftError(
      "BAD_REQUEST",
      "A positive expected draft revision is required",
      "INVALID_DRAFT_VERSION",
    );
  }
}

function requireActive(row: DraftRow): void {
  if (row.status !== "ACTIVE") {
    throw new BotDraftError(
      "CONFLICT",
      "Only an active bot draft can be changed",
      "DRAFT_NOT_ACTIVE",
    );
  }
}

async function lockBot(db: Prisma.TransactionClient, actor: Actor, botId: string): Promise<void> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM bots WHERE "id" = ${botId} AND "spaceId" = ${actor.spaceId} FOR UPDATE
  `;
  if (rows.length !== 1) throw new IsolationError();
}

function readConfig(value: unknown, table: string, id: string): AgentBehaviorConfigV1 {
  return readJsonColumn(
    AgentBehaviorConfigV1Schema,
    value,
    { table, column: "config", id },
    "reject",
  );
}

function readCompatibilityReport(value: unknown, table: string, id: string) {
  return readJsonColumn(
    AgentConfigCompatibilityReportSchema,
    value,
    { table, column: "compatibilityReport", id },
    "reject",
  );
}

function draftDto(row: DraftRow, publishedRevisionId: string | null): BotDraft {
  return BotDraftSchema.parse({
    id: row.id,
    botId: row.botId,
    baseRevisionId: row.baseRevisionId,
    publishedRevisionId,
    revisionCounter: row.revisionCounter,
    status: row.status,
    configSchemaVersion: row.configSchemaVersion,
    config: readConfig(row.config, "bot_drafts", row.id),
    configDigest: row.configDigest,
    compatibilityReport: readCompatibilityReport(row.compatibilityReport, "bot_drafts", row.id),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function revisionDto(row: RevisionRow): BotRevision {
  return BotRevisionSchema.parse({
    id: row.id,
    botId: row.botId,
    revisionNumber: row.revisionNumber,
    configSchemaVersion: row.configSchemaVersion,
    config: readConfig(row.config, "bot_revisions", row.id),
    configDigest: row.configDigest,
    dependencyDigest: row.dependencyDigest,
    compatibilityReport: readCompatibilityReport(row.compatibilityReport, "bot_revisions", row.id),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
  });
}

async function draftSource(db: Db, actor: Actor, bot: ScopedBot): Promise<DraftSource> {
  if (bot.publishedRevisionId) {
    const revision = await db.botRevision.findFirst({
      where: { id: bot.publishedRevisionId, botId: bot.id, spaceId: actor.spaceId },
    });
    if (!revision) throw new IsolationError();
    const config = readConfig(revision.config, "bot_revisions", revision.id);
    return {
      config,
      report: reviewAgentBehaviorConfig(config),
      baseRevisionId: revision.id,
    };
  }

  const [mcpServers, taughtSkills, skills] = await Promise.all([
    db.botMcpServer.findMany({
      where: { botId: bot.id, spaceId: actor.spaceId },
      select: { serverId: true, allowAllTools: true, allowedTools: true },
      orderBy: { serverId: "asc" },
    }),
    db.taughtSkill.findMany({
      where: { botId: bot.id, spaceId: actor.spaceId },
      select: { id: true },
      orderBy: { id: "asc" },
    }),
    db.agentSkill.findMany({
      where: availableInSpace({ spaceId: actor.spaceId, userId: bot.userId }),
      select: { id: true, source: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const mapped = mapLegacyBotToBehaviorConfig({
    name: bot.name,
    description: bot.description,
    instructions: bot.instructions,
    modelProvider: bot.modelProvider,
    modelId: bot.modelId,
    thinkingLevel: bot.thinkingLevel,
    disabledBuiltinTools: bot.disabledBuiltinTools,
    computerId: bot.computerId,
    memoryScope: bot.memoryScope,
    voiceId: bot.voiceId,
    autoSpeak: bot.autoSpeak,
    notifyOnFinish: bot.notifyOnFinish,
    teamChatAmbientEnabled: bot.teamChatAmbientEnabled,
    teamChatRules: bot.teamChatRules,
    crossSpaceCommunication: bot.crossSpaceCommunication,
    dailyCheckIns: bot.dailyCheckIns,
    fleetManagement: bot.fleetManagement,
    replyMode: bot.replyMode,
    webhookConfigured: bot.webhookSecretId !== null,
    skills: skills.map((skill) => ({
      skillId: skill.id,
      version: null,
      source: AgentSkillSourceSchema.parse(skill.source),
      enabled: true,
    })),
    mcpServers,
    taughtSkills,
  });
  return { config: mapped.config, report: mapped.report, baseRevisionId: null };
}

function parseUpdatedConfig(value: unknown): {
  config: AgentBehaviorConfigV1;
  report: AgentConfigCompatibilityReport;
  digest: string;
} {
  try {
    const config = parseAgentBehaviorConfig(value);
    return {
      config,
      report: reviewAgentBehaviorConfig(config),
      digest: agentBehaviorConfigDigest(config),
    };
  } catch (error) {
    if (error instanceof AgentConfigValidationError) {
      throw new BotDraftError(
        "BAD_REQUEST",
        "The agent behavior config is invalid",
        "INVALID_AGENT_CONFIG",
        { cause: error },
      );
    }
    throw error;
  }
}

async function auditDraft(
  tx: Prisma.TransactionClient,
  actor: Actor,
  bot: ScopedBot,
  action: "DRAFT_CREATED" | "DRAFT_UPDATED" | "DRAFT_RESET",
  row: DraftRow,
): Promise<void> {
  await recordAuditEventInTransaction(tx, {
    action,
    actor: { type: "user", id: actor.userId },
    organizationId: bot.space.organizationId,
    spaceId: actor.spaceId,
    target: { type: "bot_draft", id: row.id },
    metadata: {
      botId: row.botId,
      draftId: row.id,
      ...(action === "DRAFT_RESET" ? { baseRevisionId: row.baseRevisionId } : {}),
      configDigest: row.configDigest,
      revisionCounter: row.revisionCounter,
    },
  });
}

async function missingDraft(): Promise<never> {
  throw new BotDraftError("NOT_FOUND", "Bot draft not found", "DRAFT_NOT_FOUND");
}

async function lockDraft(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botId: string,
): Promise<DraftRow> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM bot_drafts WHERE "botId" = ${botId} AND "spaceId" = ${actor.spaceId} FOR UPDATE
  `;
  if (rows.length !== 1) return missingDraft();
  const row = await tx.botDraft.findFirst({ where: { botId, spaceId: actor.spaceId } });
  return row ?? missingDraft();
}

function requirePublishedPointer(bot: ScopedBot, expected: string | null): void {
  if (bot.publishedRevisionId !== expected) {
    throw new BotDraftError(
      "CONFLICT",
      "The published revision changed; read it again before changing the pointer",
      "PUBLISHED_REVISION_CONFLICT",
    );
  }
}

function requireAcknowledgements(
  report: AgentConfigCompatibilityReport,
  acknowledgedIssueCodes: readonly string[],
): void {
  if (report.status === "blocked") {
    throw new BotDraftError(
      "CONFLICT",
      "The revision has blocked compatibility or resource issues",
      "REVISION_BLOCKED",
    );
  }
  const required = new Set(
    report.issues.filter((issue) => issue.severity === "review").map((issue) => issue.code),
  );
  const acknowledged = new Set(acknowledgedIssueCodes);
  if (
    required.size !== acknowledged.size ||
    [...required].some((code) => !acknowledged.has(code))
  ) {
    throw new BotDraftError(
      "CONFLICT",
      "Every current review issue must be acknowledged",
      "REVISION_REVIEW_REQUIRED",
    );
  }
}

function operationResult(
  revisionId: string,
  draft: DraftRow,
  publishedRevisionId: string,
): BotRevisionOperationResult {
  return {
    revisionId,
    draftId: draft.id,
    draftRevisionCounter: draft.revisionCounter,
    publishedRevisionId,
  };
}

function publishedDraftDto(
  revision: RevisionRow,
  draft: DraftRow,
  stored: BotRevisionOperationResult,
): BotDraft {
  if (!revision.publishedAt) throw new IsolationError();
  return BotDraftSchema.parse({
    id: draft.id,
    botId: draft.botId,
    baseRevisionId: revision.id,
    publishedRevisionId: stored.publishedRevisionId,
    revisionCounter: stored.draftRevisionCounter,
    status: "ACTIVE",
    configSchemaVersion: revision.configSchemaVersion,
    config: readConfig(revision.config, "bot_revisions", revision.id),
    configDigest: revision.configDigest,
    compatibilityReport: readCompatibilityReport(
      revision.compatibilityReport,
      "bot_revisions",
      revision.id,
    ),
    createdAt: draft.createdAt.toISOString(),
    updatedAt: revision.publishedAt.toISOString(),
  });
}

async function replayOperation(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botId: string,
  action: BotRevisionOperationAction,
  operation: OperationRow,
): Promise<BotRevisionOperationResultDto> {
  const stored = readBotRevisionOperationResult(operation.result, operation.id);
  const revision = await tx.botRevision.findFirst({
    where: { id: stored.revisionId, botId, spaceId: actor.spaceId },
  });
  if (!revision) throw new IsolationError();
  const draft = await tx.botDraft.findFirst({
    where: { id: stored.draftId, botId, spaceId: actor.spaceId },
  });
  if (!draft) throw new IsolationError();
  return {
    revision: revisionDto(revision),
    draft:
      action === "PUBLISH"
        ? publishedDraftDto(revision, draft, stored)
        : draftDto(draft, stored.publishedRevisionId),
  };
}

async function committedOperation(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botId: string,
  action: BotRevisionOperationAction,
  idempotencyKey: string,
  requestHash: string,
): Promise<OperationRow | null> {
  const operation = await tx.botRevisionOperation.findFirst({
    where: { spaceId: actor.spaceId, botId, actorUserId: actor.userId, action, idempotencyKey },
  });
  if (!operation) return null;
  if (operation.requestHash !== requestHash) {
    throw new BotDraftError(
      "CONFLICT",
      "The idempotency key was already used for a different request",
      "IDEMPOTENCY_KEY_REUSED",
    );
  }
  return operation;
}

async function recordOperation(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botId: string,
  action: BotRevisionOperationAction,
  idempotencyKey: string,
  requestHash: string,
  result: BotRevisionOperationResult,
): Promise<void> {
  await tx.botRevisionOperation.create({
    data: {
      spaceId: actor.spaceId,
      botId,
      actorUserId: actor.userId,
      action,
      idempotencyKey,
      requestHash,
      result,
    },
  });
}

export function createBotRevisionService(prisma: PrismaClient) {
  return {
    async initializeDraft(actor: Actor, input: BotDraftInitializeInput): Promise<BotDraft> {
      return prisma.$transaction(async (tx) => {
        const bot = await loadAuthorizedBot(tx, actor, input.botId, "bot:draft:write");
        refuseArchived(bot);
        await lockBot(tx, actor, bot.id);
        const existing = await tx.botDraft.findFirst({
          where: { botId: bot.id, spaceId: actor.spaceId },
        });
        if (existing) return draftDto(existing, bot.publishedRevisionId);

        const source = await draftSource(tx, actor, bot);
        const row = await tx.botDraft.upsert({
          where: { botId: bot.id },
          create: {
            spaceId: actor.spaceId,
            botId: bot.id,
            configSchemaVersion: String(AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION),
            config: source.config,
            configDigest: agentBehaviorConfigDigest(source.config),
            compatibilityReport: source.report,
            baseRevisionId: source.baseRevisionId,
            createdByUserId: actor.userId,
            updatedByUserId: actor.userId,
          },
          update: {},
        });
        await auditDraft(tx, actor, bot, "DRAFT_CREATED", row);
        return draftDto(row, bot.publishedRevisionId);
      });
    },

    async getDraft(actor: Actor, input: BotDraftGetInput): Promise<BotDraft> {
      const bot = await loadAuthorizedBot(prisma, actor, input.botId, "bot:draft:read");
      const row = await prisma.botDraft.findFirst({
        where: { botId: bot.id, spaceId: actor.spaceId },
      });
      if (!row) return missingDraft();
      return draftDto(row, bot.publishedRevisionId);
    },

    async updateDraft(
      actor: Actor,
      input: { botId: string; expectedRevisionCounter: number; config: unknown },
    ): Promise<BotDraft> {
      return prisma.$transaction(async (tx) => {
        const bot = await loadAuthorizedBot(tx, actor, input.botId, "bot:draft:write");
        refuseArchived(bot);
        requireRevisionCounter(input.expectedRevisionCounter);
        const existing = await tx.botDraft.findFirst({
          where: { botId: bot.id, spaceId: actor.spaceId },
        });
        if (!existing) return missingDraft();
        requireActive(existing);
        const parsed = parseUpdatedConfig(input.config);
        const rows = await tx.botDraft.updateManyAndReturn({
          where: {
            id: existing.id,
            botId: bot.id,
            spaceId: actor.spaceId,
            status: "ACTIVE",
            revisionCounter: input.expectedRevisionCounter,
          },
          data: {
            config: parsed.config,
            configDigest: parsed.digest,
            compatibilityReport: parsed.report,
            revisionCounter: { increment: 1 },
            updatedByUserId: actor.userId,
          },
        });
        const row = rows[0];
        if (!row) {
          throw new BotDraftError(
            "CONFLICT",
            "The bot draft changed; read it again before saving",
            "DRAFT_VERSION_CONFLICT",
          );
        }
        await auditDraft(tx, actor, bot, "DRAFT_UPDATED", row);
        return draftDto(row, bot.publishedRevisionId);
      });
    },

    async resetDraft(actor: Actor, input: BotDraftResetInput): Promise<BotDraft> {
      return prisma.$transaction(async (tx) => {
        const bot = await loadAuthorizedBot(tx, actor, input.botId, "bot:draft:write");
        refuseArchived(bot);
        requireRevisionCounter(input.expectedRevisionCounter);
        await lockBot(tx, actor, bot.id);
        const existing = await tx.botDraft.findFirst({
          where: { botId: bot.id, spaceId: actor.spaceId },
        });
        if (!existing) return missingDraft();
        requireActive(existing);
        const source = await draftSource(tx, actor, bot);
        const rows = await tx.botDraft.updateManyAndReturn({
          where: {
            id: existing.id,
            botId: bot.id,
            spaceId: actor.spaceId,
            status: "ACTIVE",
            revisionCounter: input.expectedRevisionCounter,
          },
          data: {
            config: source.config,
            configDigest: agentBehaviorConfigDigest(source.config),
            compatibilityReport: source.report,
            baseRevisionId: source.baseRevisionId,
            revisionCounter: { increment: 1 },
            updatedByUserId: actor.userId,
          },
        });
        const row = rows[0];
        if (!row) {
          throw new BotDraftError(
            "CONFLICT",
            "The bot draft changed; read it again before resetting",
            "DRAFT_VERSION_CONFLICT",
          );
        }
        await auditDraft(tx, actor, bot, "DRAFT_RESET", row);
        return draftDto(row, bot.publishedRevisionId);
      });
    },

    async publish(actor: Actor, input: BotPublishInput): Promise<BotPublishResult> {
      const requestHash = botRevisionRequestHash("PUBLISH", input);
      return withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          await loadAuthorizedBot(tx, actor, input.botId, "bot:publish");
          await lockBot(tx, actor, input.botId);
          const bot = await loadAuthorizedBot(tx, actor, input.botId, "bot:publish");
          const committed = await committedOperation(
            tx,
            actor,
            bot.id,
            "PUBLISH",
            input.idempotencyKey,
            requestHash,
          );
          if (committed) {
            return replayOperation(tx, actor, bot.id, "PUBLISH", committed);
          }

          refuseArchived(bot);
          requireRevisionCounter(input.expectedRevisionCounter);
          requirePublishedPointer(bot, input.expectedPublishedRevisionId);
          const existing = await lockDraft(tx, actor, bot.id);
          requireActive(existing);
          if (existing.revisionCounter !== input.expectedRevisionCounter) {
            throw new BotDraftError(
              "CONFLICT",
              "The bot draft changed; read it again before publishing",
              "DRAFT_VERSION_CONFLICT",
            );
          }
          const config = readConfig(existing.config, "bot_drafts", existing.id);
          const configDigest = agentBehaviorConfigDigest(config);
          if (configDigest !== existing.configDigest) {
            throw new BotDraftError(
              "CONFLICT",
              "The stored draft config does not match its digest",
              "DRAFT_DIGEST_MISMATCH",
            );
          }
          const report = await preflightBotRevision(
            tx,
            { spaceId: actor.spaceId, botOwnerUserId: bot.userId, botId: bot.id },
            config,
            readCompatibilityReport(existing.compatibilityReport, "bot_drafts", existing.id),
          );
          requireAcknowledgements(report, input.acknowledgedIssueCodes);

          const latest = await tx.botRevision.aggregate({
            where: { botId: bot.id, spaceId: actor.spaceId },
            _max: { revisionNumber: true },
          });
          const publishedAt = new Date();
          const revision = await tx.botRevision.create({
            data: {
              spaceId: actor.spaceId,
              botId: bot.id,
              revisionNumber: (latest._max.revisionNumber ?? 0) + 1,
              configSchemaVersion: String(AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION),
              config,
              configDigest,
              dependencyDigest: null,
              displaySnapshot: config.metadata,
              changeSummary: input.changeSummary ?? null,
              sourceDraftId: existing.id,
              compatibilityReport: report,
              createdByUserId: actor.userId,
              publishedAt,
            },
          });
          const pointer = await tx.bot.updateMany({
            where: {
              id: bot.id,
              spaceId: actor.spaceId,
              publishedRevisionId: input.expectedPublishedRevisionId,
            },
            data: { publishedRevisionId: revision.id, publishedAt },
          });
          if (pointer.count !== 1) {
            throw new BotDraftError(
              "CONFLICT",
              "The published revision changed; read it again before publishing",
              "PUBLISHED_REVISION_CONFLICT",
            );
          }
          const rows = await tx.botDraft.updateManyAndReturn({
            where: {
              id: existing.id,
              botId: bot.id,
              spaceId: actor.spaceId,
              status: "ACTIVE",
              revisionCounter: input.expectedRevisionCounter,
            },
            data: {
              baseRevisionId: revision.id,
              configDigest,
              compatibilityReport: report,
              revisionCounter: { increment: 1 },
              updatedByUserId: actor.userId,
              updatedAt: publishedAt,
            },
          });
          const draft = rows[0];
          if (!draft) {
            throw new BotDraftError(
              "CONFLICT",
              "The bot draft changed; read it again before publishing",
              "DRAFT_VERSION_CONFLICT",
            );
          }

          await recordAuditEventInTransaction(tx, {
            action: "REVISION_CREATED",
            actor: { type: "user", id: actor.userId },
            organizationId: bot.space.organizationId,
            spaceId: actor.spaceId,
            target: { type: "bot_revision", id: revision.id },
            metadata: {
              botId: bot.id,
              draftId: draft.id,
              revisionId: revision.id,
              revisionNumber: revision.revisionNumber,
              configDigest,
            },
          });
          await recordAuditEventInTransaction(tx, {
            action: "REVISION_PUBLISHED",
            actor: { type: "user", id: actor.userId },
            organizationId: bot.space.organizationId,
            spaceId: actor.spaceId,
            target: { type: "bot_revision", id: revision.id },
            metadata: {
              botId: bot.id,
              draftId: draft.id,
              revisionId: revision.id,
              revisionNumber: revision.revisionNumber,
              configDigest,
              previousPublishedRevisionId: input.expectedPublishedRevisionId,
              publishedRevisionId: revision.id,
              requestHash,
            },
          });
          await recordOperation(
            tx,
            actor,
            bot.id,
            "PUBLISH",
            input.idempotencyKey,
            requestHash,
            operationResult(revision.id, draft, revision.id),
          );
          return { revision: revisionDto(revision), draft: draftDto(draft, revision.id) };
        }),
      );
    },

    async rollback(actor: Actor, input: BotRollbackInput): Promise<BotRollbackResult> {
      const requestHash = botRevisionRequestHash("ROLLBACK", input);
      return withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          await loadAuthorizedBot(tx, actor, input.botId, "bot:rollback");
          await lockBot(tx, actor, input.botId);
          const bot = await loadAuthorizedBot(tx, actor, input.botId, "bot:rollback");
          const committed = await committedOperation(
            tx,
            actor,
            bot.id,
            "ROLLBACK",
            input.idempotencyKey,
            requestHash,
          );
          if (committed) {
            return replayOperation(tx, actor, bot.id, "ROLLBACK", committed);
          }

          refuseArchived(bot);
          requirePublishedPointer(bot, input.expectedPublishedRevisionId);
          const revision = await tx.botRevision.findFirst({
            where: { id: input.targetRevisionId, botId: bot.id, spaceId: actor.spaceId },
          });
          if (!revision) throw new IsolationError();
          if (revision.status !== "PUBLISHED") {
            throw new BotDraftError(
              "CONFLICT",
              "Only a published revision can be restored",
              "REVISION_NOT_PUBLISHED",
            );
          }
          const config = readConfig(revision.config, "bot_revisions", revision.id);
          const configDigest = agentBehaviorConfigDigest(config);
          if (configDigest !== revision.configDigest) {
            throw new BotDraftError(
              "CONFLICT",
              "The stored revision config does not match its digest",
              "REVISION_DIGEST_MISMATCH",
            );
          }
          const report = await preflightBotRevision(
            tx,
            { spaceId: actor.spaceId, botOwnerUserId: bot.userId, botId: bot.id },
            config,
            readCompatibilityReport(revision.compatibilityReport, "bot_revisions", revision.id),
          );
          requireAcknowledgements(report, input.acknowledgedIssueCodes);
          const draft = await lockDraft(tx, actor, bot.id);
          const rolledBackAt = new Date();
          const pointer = await tx.bot.updateMany({
            where: {
              id: bot.id,
              spaceId: actor.spaceId,
              publishedRevisionId: input.expectedPublishedRevisionId,
            },
            data: { publishedRevisionId: revision.id, publishedAt: rolledBackAt },
          });
          if (pointer.count !== 1) {
            throw new BotDraftError(
              "CONFLICT",
              "The published revision changed; read it again before rollback",
              "PUBLISHED_REVISION_CONFLICT",
            );
          }
          await recordAuditEventInTransaction(tx, {
            action: "REVISION_ROLLED_BACK",
            actor: { type: "user", id: actor.userId },
            organizationId: bot.space.organizationId,
            spaceId: actor.spaceId,
            target: { type: "bot_revision", id: revision.id },
            metadata: {
              botId: bot.id,
              draftId: draft.id,
              revisionId: revision.id,
              revisionNumber: revision.revisionNumber,
              configDigest,
              previousPublishedRevisionId: input.expectedPublishedRevisionId,
              publishedRevisionId: revision.id,
              requestHash,
            },
          });
          await recordOperation(
            tx,
            actor,
            bot.id,
            "ROLLBACK",
            input.idempotencyKey,
            requestHash,
            operationResult(revision.id, draft, revision.id),
          );
          return { revision: revisionDto(revision), draft: draftDto(draft, revision.id) };
        }),
      );
    },

    async listRevisions(actor: Actor, input: BotRevisionsListInput): Promise<BotRevision[]> {
      const bot = await loadAuthorizedBot(prisma, actor, input.botId, "bot:revision:read");
      const rows = await prisma.botRevision.findMany({
        where: { botId: bot.id, spaceId: actor.spaceId },
        orderBy: { revisionNumber: "desc" },
      });
      const revisions: BotRevision[] = [];
      for (const row of rows) {
        try {
          revisions.push(revisionDto(row));
        } catch (error) {
          if (!(error instanceof JsonColumnMismatchError)) throw error;
          reportJsonColumnOnce(
            "Stored bot revision JSON does not match its schema; leaving the revision out",
            error.row,
          );
        }
      }
      return revisions;
    },

    async getRevision(actor: Actor, input: BotRevisionGetInput): Promise<BotRevision> {
      const bot = await loadAuthorizedBot(prisma, actor, input.botId, "bot:revision:read");
      const row = await prisma.botRevision.findFirst({
        where: { id: input.revisionId, botId: bot.id, spaceId: actor.spaceId },
      });
      if (!row) throw new IsolationError();
      return revisionDto(row);
    },
  };
}
