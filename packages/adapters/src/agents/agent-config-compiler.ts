import { createHash } from "node:crypto";
import type {
  AgentBehaviorConfigV1,
  AgentDependency,
  CompiledAgentConfig,
  CompileInput,
  CompileIssue,
  CompileReport,
  CompileResult,
  DependencyResolveContext,
  ResolvedDependency,
} from "@ella/contracts";
import { AgentBehaviorConfigV1Schema, CompiledAgentConfigSchema } from "@ella/contracts";
import { agentConfigDigest } from "@ella/core/node/agent-config-digest";
import { stableJsonValue } from "@ella/core/node/approval-effect-key";
import { z } from "zod";
import type { AgentDependencyReader } from "./agent-config-resolver.js";
import { resolveAgentDependencies } from "./agent-config-resolver.js";

export interface CompileAgentConfigOptions {
  checkedAt?: string;
  expectedConfigDigest?: string;
}

const modelMetadata = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevels: z.array(z.string()).default([]),
  capabilities: z.array(z.string()).default([]),
});
const skillMetadata = z.object({ name: z.string().min(1).optional() });
const mcpMetadata = z.object({
  name: z.string().min(1).optional(),
  revision: z.number().int().positive().optional(),
  allowedTools: z.array(z.string().min(1)),
});
const computerMetadata = z.object({ provider: z.string().min(1) });

export async function compileAgentConfig(
  input: CompileInput,
  reader: AgentDependencyReader,
  options: CompileAgentConfigOptions = {},
): Promise<CompileResult> {
  return (await compileAgentConfigWithDependencies(input, reader, options)).result;
}

export async function compileAgentConfigWithDependencies(
  input: CompileInput,
  reader: AgentDependencyReader,
  options: CompileAgentConfigOptions = {},
): Promise<{ result: CompileResult; snapshot: ResolvedDependency[] }> {
  const checkedAt = options.checkedAt ?? new Date().toISOString();
  const parsed = AgentBehaviorConfigV1Schema.safeParse(input.config);
  if (!parsed.success) {
    return { result: blocked(checkedAt, parsed.error.issues.map(schemaIssue)), snapshot: [] };
  }
  const config = parsed.data;
  const configDigest = agentConfigDigest(config);
  const issues: CompileIssue[] = [];
  if (!config.instructions.system.trim()) {
    issues.push({
      code: "INSTRUCTIONS_EMPTY",
      severity: "ERROR",
      category: "SCHEMA",
      path: "instructions.system",
      message: "Instructions must not be empty",
      autoFixable: false,
    });
  }
  if (options.expectedConfigDigest && options.expectedConfigDigest !== configDigest) {
    issues.push({
      code: "CONFIG_DIGEST_MISMATCH",
      severity: "CRITICAL",
      category: "SCHEMA",
      path: "configDigest",
      message: "The configuration digest does not match the stored revision",
      autoFixable: false,
    });
  }
  if (issues.some(({ severity }) => severity === "ERROR" || severity === "CRITICAL")) {
    return { result: blocked(checkedAt, issues), snapshot: [] };
  }
  const context: DependencyResolveContext = {
    botId: input.botId,
    revisionId: input.revisionId,
    spaceId: input.spaceId,
    actorUserId: input.actorUserId,
  };
  const dependencies = agentDependencies(config);
  const resolution = await resolveAgentDependencies(context, dependencies, reader);
  issues.push(...resolution.report);
  const resolved = new Map(resolution.resolved.map((entry) => [entry.dependencyId, entry]));
  const model = readModelMetadata(resolved.get("model"), issues);
  const tools = {
    builtinTools: config.capabilities.builtinTools
      .filter(({ id, enabled }) => enabled && resolved.has(`builtin:${id}`))
      .map(({ id }) => id),
    disabledBuiltinTools: config.capabilities.builtinTools
      .filter(({ id, enabled }) => !enabled || !resolved.has(`builtin:${id}`))
      .map(({ id }) => id),
  };
  if (
    model &&
    !model.capabilities.includes("tool-calling") &&
    (tools.builtinTools.length > 0 ||
      config.capabilities.skills.length > 0 ||
      config.capabilities.mcpServers.length > 0)
  ) {
    issues.push({
      code: "MODEL_TOOL_CALLING_UNKNOWN",
      severity: "WARNING",
      category: "MODEL",
      path: "model",
      message: "The model registry does not declare tool calling for this model",
      autoFixable: false,
    });
  }
  const skills = config.capabilities.skills.flatMap(({ skillId, required }) => {
    const entry = resolved.get(`skill:${skillId}`);
    if (!entry) return [];
    const metadata = skillMetadata.safeParse(entry.metadata ?? {});
    if (!metadata.success) {
      issues.push(resourceIssue("SKILL_METADATA_INVALID", "SKILL", entry, required));
      return [];
    }
    if (!entry.resolvedVersion && !entry.resourceDigest) {
      issues.push({
        code: "SKILL_UNVERSIONED",
        severity: required ? "ERROR" : "WARNING",
        category: "SKILL",
        resourceId: skillId,
        message: "This skill has no trustworthy version or content digest; pinning is unavailable",
        autoFixable: false,
      });
    }
    return [
      {
        skillId,
        name: metadata.data.name,
        version: entry.resolvedVersion,
        digest: entry.resourceDigest,
        status: entry.status,
      },
    ];
  });
  const mcpServers = config.capabilities.mcpServers.flatMap(
    ({ serverId, required, allowedTools }) => {
      const entry = resolved.get(`mcp:${serverId}`);
      if (!entry) return [];
      const metadata = mcpMetadata.safeParse(entry.metadata ?? {});
      if (
        !metadata.success ||
        !allowedTools.every((tool) => metadata.data.allowedTools.includes(tool))
      ) {
        issues.push(resourceIssue("MCP_TOOL_SCOPE_INVALID", "MCP", entry, required));
        return [];
      }
      return [
        {
          serverId,
          name: metadata.data.name,
          revision: metadata.data.revision,
          allowedTools,
          status: entry.status,
        },
      ];
    },
  );
  let computer: CompiledAgentConfig["computer"];
  if (config.capabilities.computer?.enabled) {
    const entry = resolved.get("computer");
    if (entry) {
      const metadata = computerMetadata.safeParse(entry.metadata ?? {});
      if (metadata.success) {
        computer = {
          computerId: entry.resourceId,
          provider: metadata.data.provider,
          status: entry.status,
        };
      } else {
        issues.push(resourceIssue("COMPUTER_METADATA_INVALID", "COMPUTER", entry, true));
      }
    }
  }
  if (issues.some(({ severity }) => severity === "ERROR" || severity === "CRITICAL")) {
    return {
      result: blocked(checkedAt, issues),
      snapshot: [...resolution.resolved, ...resolution.unresolved],
    };
  }
  const memoryScope =
    config.memory.mode === "configured" ? config.memory.policyRef! : config.memory.mode;
  const compiled = {
    schemaVersion: 1 as const,
    botId: input.botId,
    revisionId: input.revisionId,
    configDigest,
    compiledDigest: "0".repeat(64),
    instructions: { system: config.instructions.system },
    model: {
      provider: model?.provider ?? "",
      modelId: model?.modelId ?? "",
      ...(config.model.thinkingLevel ? { thinkingLevel: config.model.thinkingLevel } : {}),
      capabilities: model?.capabilities ?? [],
    },
    tools,
    skills,
    mcpServers,
    ...(computer ? { computer } : {}),
    memory: { scope: memoryScope },
    interaction: {
      replyMode: config.interaction.replyMode ?? "chat",
      autoSpeak: config.interaction.autoSpeak ?? false,
      ...(config.interaction.voiceId ? { voiceId: config.interaction.voiceId } : {}),
      ...(config.interaction.notifyOnFinish === undefined
        ? {}
        : { notifyOnFinish: config.interaction.notifyOnFinish }),
    },
  };
  const compiledDigest = compiledConfigDigest(compiled);
  const validated = CompiledAgentConfigSchema.safeParse({ ...compiled, compiledDigest });
  if (!validated.success) {
    return {
      result: blocked(checkedAt, [...issues, ...validated.error.issues.map(schemaIssue)]),
      snapshot: [...resolution.resolved, ...resolution.unresolved],
    };
  }
  return {
    result: {
      status: issues.length ? "WARNING" : "READY",
      compiledConfig: validated.data,
      report: report(checkedAt, issues),
    },
    snapshot: [...resolution.resolved, ...resolution.unresolved],
  };
}

export function agentDependencies(config: AgentBehaviorConfigV1): AgentDependency[] {
  return [
    {
      id: "model",
      type: "MODEL",
      resourceId: config.model.mode === "pinned" ? config.model.provider! : "inherit",
      required: true,
      resolutionMode: config.model.mode === "pinned" ? "PINNED" : "FLOATING",
      config: {
        ...(config.model.modelId ? { modelId: config.model.modelId } : {}),
        ...(config.model.thinkingLevel ? { thinkingLevel: config.model.thinkingLevel } : {}),
      },
    },
    ...config.capabilities.builtinTools
      .filter(({ enabled }) => enabled)
      .map(({ id }) => ({
        id: `builtin:${id}`,
        type: "BUILTIN_TOOL" as const,
        resourceId: id,
        required: true,
        resolutionMode: "PINNED" as const,
      })),
    ...config.capabilities.skills.map(({ skillId, required, expectedDigest }) => ({
      id: `skill:${skillId}`,
      type: "SKILL" as const,
      resourceId: skillId,
      required,
      resolutionMode: expectedDigest ? ("PINNED" as const) : ("FLOATING" as const),
      config: expectedDigest ? { expectedDigest } : undefined,
    })),
    ...config.capabilities.mcpServers.map(({ serverId, required, allowedTools }) => ({
      id: `mcp:${serverId}`,
      type: "MCP_SERVER" as const,
      resourceId: serverId,
      required,
      resolutionMode: "FLOATING" as const,
      config: { allowedTools },
    })),
    ...(config.capabilities.computer?.enabled
      ? [
          {
            id: "computer",
            type: "COMPUTER" as const,
            resourceId: config.capabilities.computer.computerId!,
            required: true,
            resolutionMode: "PINNED" as const,
            config: { policyRef: config.capabilities.computer.policyRef },
          },
        ]
      : []),
    ...(config.interaction.voiceId
      ? [
          {
            id: "voice",
            type: "VOICE" as const,
            resourceId: config.interaction.voiceId,
            required: true,
            resolutionMode: "PINNED" as const,
          },
        ]
      : []),
    ...(config.memory.mode === "configured"
      ? [
          {
            id: "memory",
            type: "MEMORY" as const,
            resourceId: config.memory.policyRef!,
            required: true,
            resolutionMode: "PINNED" as const,
          },
        ]
      : []),
  ];
}

export function compileReport(checkedAt: string, issues: readonly CompileIssue[]): CompileReport {
  return report(checkedAt, [...issues]);
}

export function compiledConfigDigest(config: Omit<CompiledAgentConfig, "compiledDigest">): string {
  return agentConfigDigest({
    ...config,
    compiledDigest: "0".repeat(64),
  } as unknown as AgentBehaviorConfigV1);
}

/** Stable digest of a dependency snapshot, so an attempt's resolution can be matched later. */
export function dependencySnapshotDigest(snapshot: readonly ResolvedDependency[]): string {
  return createHash("sha256").update(stableJsonValue(snapshot)).digest("hex");
}

function readModelMetadata(entry: ResolvedDependency | undefined, issues: CompileIssue[]) {
  if (!entry) return undefined;
  const parsed = modelMetadata.safeParse(entry.metadata ?? {});
  if (parsed.success) return parsed.data;
  issues.push(resourceIssue("MODEL_METADATA_INVALID", "MODEL", entry, true));
  return undefined;
}

function resourceIssue(
  code: string,
  category: CompileIssue["category"],
  entry: ResolvedDependency,
  required: boolean,
): CompileIssue {
  return {
    code,
    severity: required ? "ERROR" : "WARNING",
    category,
    resourceId: entry.resourceId,
    message: "Resolved dependency metadata is missing or invalid",
    autoFixable: false,
  };
}

function schemaIssue(issue: z.ZodIssue): CompileIssue {
  return {
    code: "CONFIG_SCHEMA_INVALID",
    severity: "ERROR",
    category: "SCHEMA",
    path: issue.path.join(".") || undefined,
    message: issue.message,
    autoFixable: false,
  };
}

function blocked(checkedAt: string, issues: CompileIssue[]): CompileResult {
  return { status: "BLOCKED", report: report(checkedAt, issues) };
}

function report(checkedAt: string, issues: CompileIssue[]): CompileReport {
  const errorCount = issues.filter(
    ({ severity }) => severity === "ERROR" || severity === "CRITICAL",
  ).length;
  const warningCount = issues.filter(({ severity }) => severity === "WARNING").length;
  return {
    status: errorCount ? "BLOCKED" : warningCount ? "WARNING" : "READY",
    total: issues.length,
    errorCount,
    warningCount,
    issues,
    checkedAt,
  };
}
