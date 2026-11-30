import type {
  CompileInput,
  CompileReport,
  ExecutionPreparationInput,
  ExecutionPreparationResult,
  PreflightResult,
} from "@ella/contracts";
import {
  CompileReportSchema,
  ExecutionPreparationResultSchema,
  PreflightResultSchema,
} from "@ella/contracts";
import { ClientError } from "@ella/core";
import type {
  AgentRevisionView,
  initializeAgentDraft,
  listAgentRevisions,
  PrismaClient,
  publishAgentRevision,
  readAgentDraft,
  readAgentRevision,
  readAgentRevisionOperation,
  rollbackAgentRevision,
  updateAgentDraft,
} from "@ella/db";
import { mapLegacyBotConfig, readJsonColumn } from "@ella/db";
import { z } from "zod";
import {
  compileAgentConfigWithDependencies,
  compileReport,
  dependencySnapshotDigest,
} from "./agent-config-compiler.js";
import type { AgentDependencyReader } from "./agent-config-resolver.js";

export interface AgentConfigRepository {
  readAgentDraft: typeof readAgentDraft;
  readAgentRevision: typeof readAgentRevision;
  readAgentRevisionOperation: typeof readAgentRevisionOperation;
  initializeAgentDraft: typeof initializeAgentDraft;
  updateAgentDraft: typeof updateAgentDraft;
  listAgentRevisions: typeof listAgentRevisions;
  publishAgentRevision: typeof publishAgentRevision;
  rollbackAgentRevision: typeof rollbackAgentRevision;
}

export interface AgentConfigServiceDeps {
  prisma: PrismaClient;
  repository: AgentConfigRepository;
  reader: AgentDependencyReader;
  authorizeBot(
    context: { botId: string; spaceId: string; actorUserId: string },
    action?: "bot:manage" | "bot:run",
  ): Promise<void>;
}

export function createAgentConfigService(deps: AgentConfigServiceDeps) {
  const authorized = async (
    input: { botId: string; spaceId: string; actorUserId: string },
    action?: "bot:manage" | "bot:run",
  ) => {
    await deps.authorizeBot(input, action);
  };
  return {
    async readDraft(input: { botId: string; spaceId: string; actorUserId: string }) {
      await authorized(input);
      const existing = await deps.repository.readAgentDraft(deps.prisma, input);
      if (existing) return existing;
      const bot = await deps.prisma.bot.findFirst({
        where: { id: input.botId, spaceId: input.spaceId },
        include: { skills: true, mcpServers: true },
      });
      if (!bot) throw new ClientError("NOT_FOUND", "Agent not found");
      const { config } = mapLegacyBotConfig({
        ...bot,
        mcpServers: bot.mcpServers.map((server) => ({
          serverId: server.serverId,
          required: true,
          allowedTools: readJsonColumn(
            z.array(z.string()),
            server.allowedTools,
            {
              table: "bot_mcp_servers",
              column: "allowedTools",
              id: server.id,
            },
            "reject",
          ),
        })),
      });
      return deps.repository.initializeAgentDraft(deps.prisma, {
        ...input,
        actorUserId: input.actorUserId,
        config,
      });
    },
    async saveDraft(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      expectedRevisionCounter?: number;
      config: CompileInput["config"];
    }) {
      await authorized(input);
      const draft = await deps.repository.readAgentDraft(deps.prisma, input);
      if (!draft) throw new ClientError("NOT_FOUND", "Agent draft not found");
      return deps.repository.updateAgentDraft(deps.prisma, {
        ...input,
        expectedRevisionCounter: input.expectedRevisionCounter ?? draft.revisionCounter,
      });
    },
    async revisions(input: { botId: string; spaceId: string; actorUserId: string }) {
      await authorized(input);
      return deps.repository.listAgentRevisions(deps.prisma, input);
    },
    async revision(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      revisionId: string;
    }) {
      await authorized(input);
      const revision = await deps.repository.readAgentRevision(deps.prisma, input);
      if (!revision) throw new ClientError("NOT_FOUND", "Agent revision not found");
      return revision;
    },
    async preflight(input: CompileInput): Promise<PreflightResult> {
      await authorized(input);
      const { result: compiled } = await compileAgentConfigWithDependencies(input, deps.reader);
      return PreflightResultSchema.parse({
        status: compiled.status,
        canPublish: compiled.status !== "BLOCKED",
        report: compiled.report,
      });
    },
    async publish(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      requestKey: string;
      changeSummary?: string | null;
    }) {
      await authorized(input);
      const published = await deps.repository.readAgentRevisionOperation(deps.prisma, input);
      if (published) return published;
      const draft = await deps.repository.readAgentDraft(deps.prisma, input);
      if (!draft) throw new ClientError("NOT_FOUND", "Agent draft not found");
      const { result: compiled, snapshot: dependencies } = await compileAgentConfigWithDependencies(
        { ...input, revisionId: "draft", config: draft.config },
        deps.reader,
      );
      if (compiled.status === "BLOCKED" || !compiled.compiledConfig) {
        throw new ClientError(
          "CONFLICT",
          "This configuration cannot be published until its errors are fixed",
        );
      }
      return deps.repository.publishAgentRevision(deps.prisma, {
        spaceId: input.spaceId,
        botId: input.botId,
        actorUserId: input.actorUserId,
        expectedRevisionCounter: draft.revisionCounter,
        config: draft.config,
        configDigest: compiled.compiledConfig.configDigest,
        dependencySnapshot: dependencies,
        validationReport: compiled.report,
        changeSummary: input.changeSummary ?? null,
        requestKey: input.requestKey,
      });
    },
    async compileRevision(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      revisionId: string;
    }) {
      await authorized(input);
      const revision = await deps.repository.readAgentRevision(deps.prisma, input);
      if (!revision) throw new ClientError("NOT_FOUND", "Agent revision not found");
      return compileAgentConfigWithDependencies(
        { ...input, config: revision.config },
        deps.reader,
        { expectedConfigDigest: revision.configDigest },
      );
    },
    async dependencies(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      revisionId: string;
    }) {
      await authorized(input);
      const revision = await deps.repository.readAgentRevision(deps.prisma, input);
      if (!revision) throw new ClientError("NOT_FOUND", "Agent revision not found");
      return revision.dependencySnapshot ?? [];
    },
    async configDiff(input: { botId: string; spaceId: string; actorUserId: string }) {
      const draft = await this.readDraft(input);
      const bot = await deps.prisma.bot.findUnique({
        where: { id: input.botId },
        select: { publishedRevisionId: true },
      });
      const published = bot?.publishedRevisionId
        ? await deps.repository.readAgentRevision(deps.prisma, {
            ...input,
            revisionId: bot.publishedRevisionId,
          })
        : null;
      return { draft, published };
    },
    async health(input: { botId: string; spaceId: string; actorUserId: string }) {
      const diff = await this.configDiff(input);
      if (!diff.published)
        return { status: "UNPUBLISHED" as const, report: null, publishedRevisionId: null };
      const { result } = await this.compileRevision({ ...input, revisionId: diff.published.id });
      return {
        status: result.status,
        report: result.report,
        publishedRevisionId: diff.published.id,
      };
    },
    async rollback(input: {
      botId: string;
      spaceId: string;
      actorUserId: string;
      revisionId: string;
      requestKey: string;
    }) {
      await authorized(input);
      const prior = await deps.repository.readAgentRevisionOperation(deps.prisma, {
        ...input,
        operation: "rollback",
      });
      if (prior) return prior;
      const revision = await deps.repository.readAgentRevision(deps.prisma, input);
      if (!revision) throw new ClientError("NOT_FOUND", "Agent revision not found");
      const { result } = await compileAgentConfigWithDependencies(
        { ...input, config: revision.config },
        deps.reader,
        { expectedConfigDigest: revision.configDigest },
      );
      if (result.status === "BLOCKED" || !result.compiledConfig) {
        throw new ClientError(
          "CONFLICT",
          "This revision cannot be rolled back to until its errors are fixed",
        );
      }
      return deps.repository.rollbackAgentRevision(deps.prisma, input);
    },
    async prepareExecution(input: ExecutionPreparationInput): Promise<ExecutionPreparationResult> {
      await authorized(input, "bot:run");
      const revision = await deps.repository.readAgentRevision(deps.prisma, input);
      if (!revision) throw new ClientError("NOT_FOUND", "Published agent revision not found");
      const { result: compiled, snapshot: dependencies } = await compileAgentConfigWithDependencies(
        { ...input, config: revision.config },
        deps.reader,
        { expectedConfigDigest: revision.configDigest },
      );
      const runIssue = input.runId
        ? await checkRunBinding(deps.prisma, input, revision)
        : undefined;
      if (runIssue)
        compiled.report = CompileReportSchema.parse(
          compileReport(compiled.report.checkedAt, [...compiled.report.issues, runIssue]),
        );
      const blocked = compiled.status === "BLOCKED" || Boolean(runIssue);
      return ExecutionPreparationResultSchema.parse({
        status: blocked ? "BLOCKED" : "READY",
        ...(blocked ? {} : { compiledConfig: compiled.compiledConfig }),
        dependencySummary: {
          total: dependencies.length,
          resolved: dependencies.filter(({ status }) => status === "RESOLVED").length,
          failed: dependencies.filter(({ status }) => status !== "RESOLVED").length,
        },
        dependencySnapshot: dependencies,
        dependencyResolutionDigest: dependencySnapshotDigest(dependencies),
        report: compiled.report,
      });
    },
  };
}

async function checkRunBinding(
  prisma: PrismaClient,
  input: ExecutionPreparationInput,
  revision: AgentRevisionView,
): Promise<CompileReport["issues"][number] | undefined> {
  const run = await prisma.run.findFirst({
    where: { id: input.runId, botId: input.botId, spaceId: input.spaceId },
    select: {
      agentRevisionId: true,
      agentConfigDigest: true,
      agentBindingStatus: true,
      bot: { select: { publishedRevisionId: true } },
    },
  });
  if (!run) throw new ClientError("NOT_FOUND", "Run not found");
  const mismatch = (message: string): CompileReport["issues"][number] => ({
    code: "RUN_REVISION_MISMATCH",
    severity: "CRITICAL",
    category: "COMPATIBILITY",
    resourceId: revision.id,
    message,
    autoFixable: false,
  });
  if (run.agentBindingStatus === "INVALID") {
    return {
      code: "RUN_BINDING_INVALID",
      severity: "CRITICAL",
      category: "COMPATIBILITY",
      resourceId: revision.id,
      message: "The run's agent revision binding is no longer valid",
      autoFixable: false,
    };
  }
  // A pinned run executes the revision it was created with, even after the bot publishes again.
  if (run.agentRevisionId) {
    if (run.agentRevisionId !== revision.id || run.agentConfigDigest !== revision.configDigest) {
      return mismatch("The run is bound to a different agent revision than the one being prepared");
    }
    return undefined;
  }
  // Legacy runs were never pinned; they follow the bot's current published revision.
  if (run.bot.publishedRevisionId === revision.id) return undefined;
  return mismatch("The run is not bound to the bot's current published revision");
}
