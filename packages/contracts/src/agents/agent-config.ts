import { z } from "zod";

const IdSchema = z.string().trim().min(1).max(200);
const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const TimestampSchema = z.string().datetime();

const BuiltinToolConfigSchema = z.strictObject({
  id: IdSchema,
  enabled: z.boolean(),
});

const SkillReferenceSchema = z.strictObject({
  skillId: IdSchema,
  required: z.boolean(),
  expectedDigest: DigestSchema.optional(),
});

const McpServerReferenceSchema = z.strictObject({
  serverId: IdSchema,
  allowedTools: z.array(IdSchema).max(500),
  required: z.boolean(),
});

const ComputerReferenceSchema = z.strictObject({
  enabled: z.boolean(),
  computerId: IdSchema.optional(),
  policyRef: IdSchema.optional(),
});

export const AgentBehaviorConfigV1Schema = z
  .strictObject({
    schemaVersion: z.literal(1),
    instructions: z
      .strictObject({
        system: z.string().max(64_000),
        responseStyle: z.string().trim().max(8_000).optional(),
        language: z.string().trim().min(1).max(32).optional(),
      })
      .superRefine((instructions, ctx) => {
        if (/\{\{|\}\}|\{%|%\}|\$\{|<%|%>|process\.env|secret:\/\//i.test(instructions.system)) {
          ctx.addIssue({
            code: "custom",
            path: ["system"],
            message: "Instructions must not contain template interpolation or secret references",
          });
        }
      }),
    model: z.strictObject({
      mode: z.enum(["inherit", "pinned"]),
      provider: IdSchema.optional(),
      modelId: IdSchema.optional(),
      thinkingLevel: z.string().trim().min(1).max(32).optional(),
      fallbackPolicy: z.enum(["disabled", "configured-order"]).optional(),
    }),
    capabilities: z
      .strictObject({
        builtinTools: z.array(BuiltinToolConfigSchema).max(500),
        skills: z.array(SkillReferenceSchema).max(200),
        mcpServers: z.array(McpServerReferenceSchema).max(100),
        computer: ComputerReferenceSchema.optional(),
      })
      .superRefine((capabilities, ctx) => {
        rejectDuplicates(
          capabilities.builtinTools.map(({ id }) => id),
          ["builtinTools"],
          "Builtin tool ids must be unique",
          ctx,
        );
        rejectDuplicates(
          capabilities.skills.map(({ skillId }) => skillId),
          ["skills"],
          "Skill ids must be unique",
          ctx,
        );
        rejectDuplicates(
          capabilities.mcpServers.map(({ serverId }) => serverId),
          ["mcpServers"],
          "MCP server ids must be unique",
          ctx,
        );
        if (capabilities.computer?.enabled && !capabilities.computer.computerId) {
          ctx.addIssue({
            code: "custom",
            path: ["computer", "computerId"],
            message: "An enabled computer requires a computerId",
          });
        }
      }),
    memory: z.strictObject({
      mode: z.enum(["disabled", "existing-policy", "configured"]),
      policyRef: IdSchema.optional(),
    }),
    interaction: z.strictObject({
      replyMode: z.string().trim().min(1).max(64).optional(),
      autoSpeak: z.boolean().optional(),
      voiceId: IdSchema.optional(),
      notifyOnFinish: z.boolean().optional(),
    }),
    safety: z.strictObject({
      requestedPermissions: z.array(IdSchema).max(100),
      approvalProfileRef: IdSchema.optional(),
      networkProfileRef: IdSchema.optional(),
    }),
    metadata: z.strictObject({
      displayName: z.string().trim().min(1).max(120),
      description: z.string().trim().max(2_000),
      tags: z.array(z.string().trim().min(1).max(64)).max(50),
    }),
  })
  .superRefine((config, ctx) => {
    if (config.model.mode === "pinned") {
      if (!config.model.provider) {
        ctx.addIssue({
          code: "custom",
          path: ["model", "provider"],
          message: "A pinned model requires a provider",
        });
      }
      if (!config.model.modelId) {
        ctx.addIssue({
          code: "custom",
          path: ["model", "modelId"],
          message: "A pinned model requires a modelId",
        });
      }
    } else if (config.model.provider || config.model.modelId) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "An inherited model cannot pin a provider or modelId",
      });
    }
    if (config.memory.mode === "configured" && !config.memory.policyRef) {
      ctx.addIssue({
        code: "custom",
        path: ["memory", "policyRef"],
        message: "Configured memory requires a policyRef",
      });
    }
    rejectDuplicates(
      config.safety.requestedPermissions,
      ["safety", "requestedPermissions"],
      "Requested permissions must be unique",
      ctx,
    );
    rejectDuplicates(
      config.metadata.tags,
      ["metadata", "tags"],
      "Metadata tags must be unique",
      ctx,
    );
  });

export type AgentBehaviorConfigV1 = z.infer<typeof AgentBehaviorConfigV1Schema>;

export const AgentDependencyTypeSchema = z.enum([
  "MODEL",
  "BUILTIN_TOOL",
  "SKILL",
  "MCP_SERVER",
  "COMPUTER",
  "VOICE",
  "MEMORY",
]);
export type AgentDependencyType = z.infer<typeof AgentDependencyTypeSchema>;

export const AgentDependencySchema = z.strictObject({
  id: IdSchema,
  type: AgentDependencyTypeSchema,
  resourceId: IdSchema,
  version: z.string().trim().min(1).max(200).optional(),
  required: z.boolean(),
  resolutionMode: z.enum(["PINNED", "FLOATING"]),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type AgentDependency = z.infer<typeof AgentDependencySchema>;

export const ResolvedDependencySchema = z.strictObject({
  dependencyId: IdSchema,
  type: AgentDependencyTypeSchema,
  resourceId: IdSchema,
  resolvedVersion: z.string().trim().min(1).max(200).optional(),
  resourceDigest: DigestSchema.optional(),
  status: z.enum(["RESOLVED", "MISSING", "DISABLED", "INCOMPATIBLE", "FORBIDDEN", "REVOKED"]),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ResolvedDependency = z.infer<typeof ResolvedDependencySchema>;

export const AgentDependencySnapshotSchema = z.array(ResolvedDependencySchema).max(1_000);
export type AgentDependencySnapshot = z.infer<typeof AgentDependencySnapshotSchema>;

export const DependencyResolveContextSchema = z.strictObject({
  botId: IdSchema,
  revisionId: IdSchema,
  spaceId: IdSchema,
  actorUserId: IdSchema,
});
export type DependencyResolveContext = z.infer<typeof DependencyResolveContextSchema>;

export const CompileSeveritySchema = z.enum(["INFO", "WARNING", "ERROR", "CRITICAL"]);
export type CompileSeverity = z.infer<typeof CompileSeveritySchema>;

export const CompileIssueCategorySchema = z.enum([
  "SCHEMA",
  "MODEL",
  "TOOL",
  "SKILL",
  "MCP",
  "COMPUTER",
  "MEMORY",
  "SECURITY",
  "COMPATIBILITY",
]);
export type CompileIssueCategory = z.infer<typeof CompileIssueCategorySchema>;

export const CompileIssueSchema = z.strictObject({
  code: z.string().trim().min(1).max(120),
  severity: CompileSeveritySchema,
  category: CompileIssueCategorySchema,
  message: z.string().trim().min(1).max(2_000),
  path: z.string().trim().min(1).max(500).optional(),
  resourceId: IdSchema.optional(),
  suggestion: z.string().trim().min(1).max(2_000).optional(),
  autoFixable: z.boolean(),
});
export type CompileIssue = z.infer<typeof CompileIssueSchema>;

export const DependencyResolveResultSchema = z.strictObject({
  resolved: z.array(ResolvedDependencySchema).max(1_000),
  unresolved: z.array(ResolvedDependencySchema).max(1_000),
  report: z.array(CompileIssueSchema).max(1_000),
});
export type DependencyResolveResult = z.infer<typeof DependencyResolveResultSchema>;

export const CompileStatusSchema = z.enum(["READY", "WARNING", "BLOCKED"]);
export type CompileStatus = z.infer<typeof CompileStatusSchema>;

export const CompileReportSchema = z
  .strictObject({
    status: CompileStatusSchema,
    total: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    warningCount: z.number().int().nonnegative(),
    issues: z.array(CompileIssueSchema),
    checkedAt: TimestampSchema,
  })
  .superRefine((report, ctx) => {
    const errors = report.issues.filter(
      ({ severity }) => severity === "ERROR" || severity === "CRITICAL",
    ).length;
    const warnings = report.issues.filter(({ severity }) => severity === "WARNING").length;
    if (report.total !== report.issues.length) {
      ctx.addIssue({ code: "custom", message: "Report total must match issue count" });
    }
    if (report.errorCount !== errors) {
      ctx.addIssue({ code: "custom", message: "Report errorCount must match issue severities" });
    }
    if (report.warningCount !== warnings) {
      ctx.addIssue({ code: "custom", message: "Report warningCount must match issue severities" });
    }
    const expected = errors > 0 ? "BLOCKED" : warnings > 0 ? "WARNING" : "READY";
    if (report.status !== expected) {
      ctx.addIssue({ code: "custom", message: `Report status must be ${expected}` });
    }
  });
export type CompileReport = z.infer<typeof CompileReportSchema>;

export const PreflightResultSchema = z
  .strictObject({
    status: CompileStatusSchema,
    canPublish: z.boolean(),
    report: CompileReportSchema,
  })
  .superRefine((result, ctx) => {
    if (result.status !== result.report.status) {
      ctx.addIssue({ code: "custom", message: "Preflight status must match report status" });
    }
    if (result.canPublish !== (result.report.status !== "BLOCKED")) {
      ctx.addIssue({ code: "custom", message: "Only ready or warning configurations can publish" });
    }
  });
export type PreflightResult = z.infer<typeof PreflightResultSchema>;

export const ResolvedSkillSchema = z.strictObject({
  skillId: IdSchema,
  name: z.string().trim().min(1).max(200).optional(),
  version: z.string().trim().min(1).max(200).optional(),
  digest: DigestSchema.optional(),
  status: z.enum(["RESOLVED", "MISSING", "DISABLED", "INCOMPATIBLE", "FORBIDDEN", "REVOKED"]),
});
export type ResolvedSkill = z.infer<typeof ResolvedSkillSchema>;

export const ResolvedMcpServerSchema = z.strictObject({
  serverId: IdSchema,
  name: z.string().trim().min(1).max(200).optional(),
  revision: z.number().int().positive().optional(),
  allowedTools: z.array(IdSchema),
  status: z.enum(["RESOLVED", "MISSING", "DISABLED", "INCOMPATIBLE", "FORBIDDEN", "REVOKED"]),
});
export type ResolvedMcpServer = z.infer<typeof ResolvedMcpServerSchema>;

export const ResolvedComputerSchema = z.strictObject({
  computerId: IdSchema,
  provider: IdSchema,
  status: z.enum(["RESOLVED", "MISSING", "DISABLED", "INCOMPATIBLE", "FORBIDDEN", "REVOKED"]),
});
export type ResolvedComputer = z.infer<typeof ResolvedComputerSchema>;

export const CompiledAgentConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  botId: IdSchema,
  revisionId: IdSchema,
  configDigest: DigestSchema,
  compiledDigest: DigestSchema,
  instructions: z.strictObject({ system: z.string().min(1).max(64_000) }),
  model: z.strictObject({
    provider: IdSchema,
    modelId: IdSchema,
    thinkingLevel: z.string().trim().min(1).max(32).optional(),
    capabilities: z.array(z.string().trim().min(1).max(120)).max(200),
  }),
  tools: z.strictObject({
    builtinTools: z.array(IdSchema).max(500),
    disabledBuiltinTools: z.array(IdSchema).max(500),
  }),
  skills: z.array(ResolvedSkillSchema).max(200),
  mcpServers: z.array(ResolvedMcpServerSchema).max(100),
  computer: ResolvedComputerSchema.optional(),
  memory: z.strictObject({ scope: z.string().trim().min(1).max(200) }),
  interaction: z.strictObject({
    replyMode: z.string().trim().min(1).max(64),
    autoSpeak: z.boolean(),
    voiceId: IdSchema.optional(),
    notifyOnFinish: z.boolean().optional(),
  }),
});
export type CompiledAgentConfig = z.infer<typeof CompiledAgentConfigSchema>;

export const CompileInputSchema = z.strictObject({
  botId: IdSchema,
  revisionId: IdSchema,
  spaceId: IdSchema,
  actorUserId: IdSchema,
  config: AgentBehaviorConfigV1Schema,
});
export type CompileInput = z.infer<typeof CompileInputSchema>;

export const CompileResultSchema = z
  .strictObject({
    status: CompileStatusSchema,
    compiledConfig: CompiledAgentConfigSchema.optional(),
    report: CompileReportSchema,
  })
  .superRefine((result, ctx) => {
    if (result.status === "BLOCKED" && result.compiledConfig) {
      ctx.addIssue({ code: "custom", message: "A blocked compile cannot include compiledConfig" });
    }
    if (result.status !== "BLOCKED" && !result.compiledConfig) {
      ctx.addIssue({ code: "custom", message: "A successful compile requires compiledConfig" });
    }
    if (result.status !== result.report.status) {
      ctx.addIssue({ code: "custom", message: "Compile status must match report status" });
    }
  });
export type CompileResult = z.infer<typeof CompileResultSchema>;

export const ExecutionPreparationInputSchema = z.strictObject({
  botId: IdSchema,
  revisionId: IdSchema,
  spaceId: IdSchema,
  actorUserId: IdSchema,
  runId: IdSchema.optional(),
});
export type ExecutionPreparationInput = z.infer<typeof ExecutionPreparationInputSchema>;

export const ExecutionPreparationResultSchema = z
  .strictObject({
    status: z.enum(["READY", "BLOCKED"]),
    compiledConfig: CompiledAgentConfigSchema.optional(),
    dependencySummary: z.strictObject({
      total: z.number().int().nonnegative(),
      resolved: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
    dependencySnapshot: AgentDependencySnapshotSchema,
    dependencyResolutionDigest: DigestSchema,
    report: CompileReportSchema,
  })
  .superRefine((result, ctx) => {
    if (result.status === "READY" && !result.compiledConfig) {
      ctx.addIssue({
        code: "custom",
        message: "Ready execution preparation requires compiledConfig",
      });
    }
    if (result.status === "BLOCKED" && result.compiledConfig) {
      ctx.addIssue({
        code: "custom",
        message: "Blocked execution preparation cannot include config",
      });
    }
  });
export type ExecutionPreparationResult = z.infer<typeof ExecutionPreparationResultSchema>;

type RefinementContext = z.RefinementCtx;

function rejectDuplicates(
  values: string[],
  path: (string | number)[],
  message: string,
  ctx: RefinementContext,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) {
      ctx.addIssue({ code: "custom", path: [...path, index], message });
    }
    seen.add(value);
  });
}
