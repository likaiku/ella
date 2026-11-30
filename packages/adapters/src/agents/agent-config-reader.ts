import { createHash } from "node:crypto";
import type { SecretStore } from "@ella/adapter-kit";
import type {
  AgentDependency,
  AgentDependencyType,
  CompileIssue,
  CompileIssueCategory,
  DependencyResolveContext,
} from "@ella/contracts";
import { BUILTIN_TOOL_NAMES, canonicalPiProviderId } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { availableInSpace, readJsonColumn } from "@ella/db";
import { z } from "zod";
import { isKnownSandboxKind } from "../computers/sandbox/sandbox-kind-capabilities.js";
import { resolveDeploymentModel } from "../models/deployment-model.js";
import { resolveMemberMainModel } from "../models/model-roles.js";
import { validateConnectedModelChoice } from "../models/model-selection.js";
import { listPiCatalog } from "../runtime/pi/models/pi-models.js";
import type { AgentDependencyReader, AgentDependencyReadResult } from "./agent-config-resolver.js";

const toolListSchema = z.array(z.string().min(1).max(200)).max(500);

export interface AgentDependencyReaderDeps {
  prisma: PrismaClient;
  secretStore: Pick<SecretStore, "load">;
  hostedProvider?: string;
  authorize(
    context: DependencyResolveContext,
    action: string,
    resourceId: string,
  ): Promise<boolean>;
  mcpToolCatalog?(context: DependencyResolveContext, serverId: string): Promise<string[] | null>;
}

export function createAgentDependencyReader(
  deps: AgentDependencyReaderDeps,
): AgentDependencyReader {
  return {
    async read(context, dependency) {
      try {
        switch (dependency.type) {
          case "MODEL":
            return await readModel(deps, context, dependency);
          case "BUILTIN_TOOL":
            return builtin(dependency);
          case "SKILL":
            return await readSkill(deps, context, dependency);
          case "MCP_SERVER":
            return await readMcp(deps, context, dependency);
          case "COMPUTER":
            return await readComputer(deps, context, dependency);
          case "VOICE":
            return unavailable(dependency, "VOICE_POLICY_NOT_CONFIGURED");
          case "MEMORY":
            return unavailable(dependency, "MEMORY_POLICY_NOT_CONFIGURED");
        }
      } catch (error) {
        if (error instanceof Error && error.name === "IsolationError") {
          return unavailable(dependency, "DEPENDENCY_FORBIDDEN", "FORBIDDEN");
        }
        throw error;
      }
    },
  };
}

function result(
  dependency: AgentDependency,
  status: AgentDependencyReadResult["dependency"]["status"],
  extra: Partial<AgentDependencyReadResult["dependency"]> = {},
  issues: CompileIssue[] = [],
): AgentDependencyReadResult {
  return {
    dependency: {
      dependencyId: dependency.id,
      type: dependency.type,
      resourceId: dependency.resourceId,
      status,
      ...extra,
    },
    issues,
  };
}

function unavailable(
  dependency: AgentDependency,
  code: string,
  status: AgentDependencyReadResult["dependency"]["status"] = "MISSING",
  category?: CompileIssueCategory,
): AgentDependencyReadResult {
  return result(dependency, status, {}, [
    {
      code,
      severity: dependency.required ? "ERROR" : "WARNING",
      category: category ?? categoryFor(dependency.type),
      resourceId: dependency.resourceId,
      message: "The dependency is unavailable in the current security context",
      autoFixable: false,
    },
  ]);
}

function categoryFor(type: AgentDependencyType): CompileIssueCategory {
  const categories: Record<AgentDependencyType, CompileIssueCategory> = {
    MODEL: "MODEL",
    BUILTIN_TOOL: "TOOL",
    SKILL: "SKILL",
    MCP_SERVER: "MCP",
    COMPUTER: "COMPUTER",
    VOICE: "COMPATIBILITY",
    MEMORY: "MEMORY",
  };
  return categories[type];
}

function builtin(dependency: AgentDependency): AgentDependencyReadResult {
  return (BUILTIN_TOOL_NAMES as readonly string[]).includes(dependency.resourceId)
    ? result(dependency, "RESOLVED", { resolvedVersion: "current", metadata: {} })
    : unavailable(dependency, "BUILTIN_TOOL_UNKNOWN", "INCOMPATIBLE");
}

async function readSkill(
  deps: AgentDependencyReaderDeps,
  context: DependencyResolveContext,
  dependency: AgentDependency,
): Promise<AgentDependencyReadResult> {
  const row = await deps.prisma.agentSkill.findFirst({
    where: {
      id: dependency.resourceId,
      ...availableInSpace({ spaceId: context.spaceId, userId: context.actorUserId }),
    },
    select: { id: true, name: true, content: true },
  });
  if (!row) return result(dependency, "MISSING");
  return result(dependency, "RESOLVED", {
    resourceDigest: createHash("sha256").update(row.content).digest("hex"),
    metadata: { name: row.name },
  });
}

async function readModel(
  deps: AgentDependencyReaderDeps,
  context: DependencyResolveContext,
  dependency: AgentDependency,
): Promise<AgentDependencyReadResult> {
  const scope = { spaceId: context.spaceId, userId: context.actorUserId };
  let provider = dependency.resourceId;
  let modelId =
    typeof dependency.config?.modelId === "string" ? dependency.config.modelId : undefined;
  if (dependency.resolutionMode === "FLOATING") {
    const main = await resolveMemberMainModel(deps, scope);
    const fallback = resolveDeploymentModel();
    provider = main?.provider ?? fallback.provider;
    modelId = main?.modelId ?? fallback.model;
    if (!provider || !modelId || (!main && !fallback.configured)) {
      return result(dependency, "MISSING");
    }
  }
  provider = canonicalPiProviderId(provider);
  if (!modelId) return result(dependency, "INCOMPATIBLE");
  const invalid = await validateConnectedModelChoice(
    deps.prisma,
    deps.secretStore,
    scope,
    provider,
    modelId,
    { hostedProvider: deps.hostedProvider },
  );
  if (invalid) return unavailable(dependency, "MODEL_NOT_CONNECTED", "FORBIDDEN", "MODEL");
  const entry = listPiCatalog().find(
    (candidate) => candidate.provider === provider && candidate.id === modelId,
  );
  const thinkingLevel =
    typeof dependency.config?.thinkingLevel === "string"
      ? dependency.config.thinkingLevel
      : undefined;
  if (thinkingLevel && !entry?.thinkingLevels?.includes(thinkingLevel as never)) {
    return unavailable(dependency, "MODEL_THINKING_LEVEL_UNSUPPORTED", "INCOMPATIBLE", "MODEL");
  }
  const capabilities = [
    ...(entry?.reasoning ? ["reasoning"] : []),
    ...(entry?.images ? ["vision"] : []),
  ];
  return result(
    dependency,
    "RESOLVED",
    {
      resolvedVersion: modelId,
      metadata: {
        provider,
        modelId,
        thinkingLevels: entry?.thinkingLevels ?? [],
        capabilities,
      },
    },
    entry
      ? []
      : [
          {
            code: "MODEL_CAPABILITIES_UNKNOWN",
            severity: "WARNING",
            category: "MODEL",
            resourceId: modelId,
            message: "The registry has no capability metadata for this live model",
            autoFixable: false,
          },
        ],
  );
}

async function readMcp(
  deps: AgentDependencyReaderDeps,
  context: DependencyResolveContext,
  dependency: AgentDependency,
): Promise<AgentDependencyReadResult> {
  const server = await deps.prisma.mcpServer.findFirst({
    where: {
      id: dependency.resourceId,
      ...availableInSpace({ spaceId: context.spaceId, userId: context.actorUserId }),
    },
    select: {
      id: true,
      name: true,
      revision: true,
      enabled: true,
      allBots: true,
      healthStatus: true,
    },
  });
  if (!server) return result(dependency, "MISSING");
  if (!server.enabled) return result(dependency, "DISABLED");
  if (server.healthStatus === "error") return result(dependency, "DISABLED");
  const assignment = await deps.prisma.botMcpServer.findFirst({
    where: {
      botId: context.botId,
      spaceId: context.spaceId,
      serverId: server.id,
      userId: context.actorUserId,
    },
    select: { allowAllTools: true, allowedTools: true },
  });
  if (!server.allBots && !assignment) return result(dependency, "FORBIDDEN");
  if (assignment?.allowAllTools) {
    return unavailable(dependency, "MCP_ALLOW_ALL_REQUIRES_REVIEW", "INCOMPATIBLE", "MCP");
  }
  const assigned = assignment
    ? readJsonColumn(
        toolListSchema,
        assignment.allowedTools,
        { table: "bot_mcp_servers", column: "allowedTools", id: server.id },
        "reject",
      )
    : [];
  const requested = toolListSchema.safeParse(dependency.config?.allowedTools);
  if (!requested.success || requested.data.length === 0) {
    return unavailable(dependency, "MCP_TOOL_SCOPE_EMPTY", "INCOMPATIBLE", "MCP");
  }
  if (requested.data.some((tool) => !assigned.includes(tool))) {
    return result(dependency, "FORBIDDEN");
  }
  const discovered = (await deps.mcpToolCatalog?.(context, server.id)) ?? null;
  if (!discovered) {
    return unavailable(dependency, "MCP_TOOL_SCOPE_UNKNOWN", "INCOMPATIBLE", "MCP");
  }
  if (requested.data.some((tool) => !discovered.includes(tool))) {
    return unavailable(dependency, "MCP_TOOL_NOT_FOUND", "INCOMPATIBLE", "MCP");
  }
  return result(dependency, "RESOLVED", {
    resolvedVersion: String(server.revision),
    metadata: { name: server.name, revision: server.revision, allowedTools: requested.data },
  });
}

async function readComputer(
  deps: AgentDependencyReaderDeps,
  context: DependencyResolveContext,
  dependency: AgentDependency,
): Promise<AgentDependencyReadResult> {
  const computer = await deps.prisma.computer.findFirst({
    where: { id: dependency.resourceId, spaceId: context.spaceId },
    select: { id: true, kind: true, state: true },
  });
  if (!computer) return result(dependency, "MISSING");
  if (!isKnownSandboxKind(computer.kind)) {
    return unavailable(dependency, "COMPUTER_PROVIDER_UNKNOWN", "INCOMPATIBLE", "COMPUTER");
  }
  if (["error", "suspended", "suspending", "deleting", "deleted"].includes(computer.state)) {
    return result(dependency, "DISABLED");
  }
  if (!(await deps.authorize(context, "computer:use", computer.id))) {
    return result(dependency, "FORBIDDEN");
  }
  return result(
    dependency,
    "RESOLVED",
    {
      resolvedVersion: computer.state,
      metadata: { provider: computer.kind },
    },
    [
      {
        code: "COMPUTER_AUTHORITY_NOT_GRANTED",
        severity: "INFO",
        category: "SECURITY",
        resourceId: computer.id,
        message:
          "Computer use does not grant OS, file, or network authority; run policy still applies",
        autoFixable: false,
      },
    ],
  );
}
