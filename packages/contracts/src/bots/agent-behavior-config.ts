import * as z from "zod";
import { ReplyModeSchema, ThinkingLevelSchema } from "../ids.js";
import type { AgentSkillSource } from "../skills/agent-skills.js";
import { AgentSkillSourceSchema } from "../skills/agent-skills.js";
import { TEAM_CHAT_RULES_MAX_LENGTH } from "../threads/external-conversations.js";
import {
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
} from "./bot.js";
import { MemoryScopeSchema } from "./bot-memory.js";
import { BUILTIN_TOOL_NAMES, BuiltinToolNameSchema, isBuiltinToolName } from "./builtin-tools.js";

export const AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION = 1 as const;

const ResourceId = z.string().min(1).max(200);
const NullableResourceId = ResourceId.nullable();
const OrderedTextRules = z.array(z.string().min(1).max(2_000)).max(32);

const AgentBehaviorMetadataSchema = z.strictObject({
  displayName: z.string().max(BOT_NAME_MAX_LENGTH),
  description: z.string().max(BOT_DESCRIPTION_MAX_LENGTH),
  tags: z.array(z.string().min(1).max(64)).max(32),
});

const AgentBehaviorInstructionsSchema = z.strictObject({
  system: z.string().max(BOT_INSTRUCTIONS_MAX_LENGTH),
  outputLanguage: z.string().min(1).max(120).nullable(),
  style: z.string().max(4_000),
  boundaries: OrderedTextRules,
  taskRules: OrderedTextRules,
  role: z.string().max(2_000),
});

/** Nullable model options are requested preferences, not verified provider capabilities. */
const AgentBehaviorModelSchema = z
  .strictObject({
    mode: z.enum(["inherit", "pinned"]),
    provider: z.string().min(1).max(80).nullable(),
    modelId: z.string().min(1).max(200).nullable(),
    thinkingLevel: ThinkingLevelSchema.nullable().default(null),
    temperature: z.number().min(0).max(2).nullable().default(null),
    contextWindow: z.number().int().min(1).max(2_147_483_647).nullable().default(null),
    toolCalling: z.boolean().nullable().default(null),
    structuredOutput: z.boolean().nullable().default(null),
    multimodal: z.boolean().nullable().default(null),
    streaming: z.boolean().nullable().default(null),
    fallbackPolicy: z.enum(["disabled"]).default("disabled"),
  })
  .superRefine((model, ctx) => {
    if (model.mode === "pinned") {
      if (model.provider === null) {
        ctx.addIssue({
          code: "custom",
          message: "A pinned model requires a provider",
          path: ["provider"],
        });
      }
      if (model.modelId === null) {
        ctx.addIssue({
          code: "custom",
          message: "A pinned model requires a model id",
          path: ["modelId"],
        });
      }
      return;
    }
    if (model.provider !== null || model.modelId !== null) {
      ctx.addIssue({
        code: "custom",
        message: "An inherited model cannot retain a partial pin",
        path: ["provider"],
      });
    }
  });

function duplicateIndexes<T>(items: readonly T[], id: (item: T) => string): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  items.forEach((item, index) => {
    const value = id(item);
    if (seen.has(value)) duplicates.push(index);
    seen.add(value);
  });
  return duplicates;
}

const BuiltinToolPreferenceSchema = z.strictObject({
  id: BuiltinToolNameSchema,
  enabled: z.boolean(),
});
const SkillReferenceSchema = z.strictObject({
  skillId: ResourceId,
  version: z.string().min(1).max(120).nullable(),
  source: AgentSkillSourceSchema,
  enabled: z.boolean(),
});
const McpServerReferenceSchema = z.strictObject({
  serverId: ResourceId,
  allowedTools: z.array(z.string().min(1).max(200)).max(256),
});

const AgentBehaviorCapabilitiesSchema = z.strictObject({
  builtinTools: z
    .array(BuiltinToolPreferenceSchema)
    .max(BUILTIN_TOOL_NAMES.length)
    .superRefine((tools, ctx) => {
      for (const index of duplicateIndexes(tools, (tool) => tool.id)) {
        ctx.addIssue({
          code: "custom",
          message: "Built-in tool ids must be unique",
          path: [index, "id"],
        });
      }
    }),
  skills: z
    .array(SkillReferenceSchema)
    .max(100)
    .superRefine((skills, ctx) => {
      for (const index of duplicateIndexes(skills, (skill) => skill.skillId)) {
        ctx.addIssue({
          code: "custom",
          message: "Skill ids must be unique",
          path: [index, "skillId"],
        });
      }
    }),
  mcpServers: z
    .array(McpServerReferenceSchema)
    .max(50)
    .superRefine((servers, ctx) => {
      for (const index of duplicateIndexes(servers, (server) => server.serverId)) {
        ctx.addIssue({
          code: "custom",
          message: "MCP server ids must be unique",
          path: [index, "serverId"],
        });
      }
    }),
  computerId: NullableResourceId,
});

const AgentBehaviorMemorySchema = z.strictObject({
  mode: z.union([z.literal("disabled"), MemoryScopeSchema]),
  policyRef: NullableResourceId,
});

const AgentBehaviorKnowledgeSchema = z.strictObject({
  spaceId: NullableResourceId,
  ragConfigId: NullableResourceId,
  contextStrategy: z.enum(["auto", "always", "never"]),
});

const AgentBehaviorInteractionSchema = z.strictObject({
  replyMode: ReplyModeSchema,
  voiceId: NullableResourceId,
  autoSpeak: z.boolean(),
  notifyOnFinish: z.boolean(),
});

const AgentBehaviorAdvancedSchema = z.strictObject({
  teamChat: z.strictObject({
    ambient: z.boolean(),
    rules: z.string().max(TEAM_CHAT_RULES_MAX_LENGTH),
  }),
  crossSpaceCommunication: z.boolean(),
  dailyCheckIns: z.boolean(),
  fleetManagement: z.boolean(),
  webhook: z.strictObject({ enabled: z.boolean() }),
});

const AgentBehaviorSafetySchema = z.strictObject({
  requestedPermissions: z.array(z.string().min(1).max(200)).max(64),
  approvalProfileRef: NullableResourceId,
  networkProfileRef: NullableResourceId,
});

export const AgentBehaviorConfigV1Schema = z.strictObject({
  schemaVersion: z.literal(AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION),
  metadata: AgentBehaviorMetadataSchema,
  instructions: AgentBehaviorInstructionsSchema,
  model: AgentBehaviorModelSchema,
  capabilities: AgentBehaviorCapabilitiesSchema,
  memory: AgentBehaviorMemorySchema,
  knowledge: AgentBehaviorKnowledgeSchema,
  interaction: AgentBehaviorInteractionSchema,
  advanced: AgentBehaviorAdvancedSchema,
  safety: AgentBehaviorSafetySchema,
});
export type AgentBehaviorConfigV1 = z.infer<typeof AgentBehaviorConfigV1Schema>;
export type AgentBehaviorConfigMetadata = AgentBehaviorConfigV1["metadata"];
export type AgentBehaviorConfigMetadataInput = Partial<AgentBehaviorConfigMetadata>;

export const AgentConfigIssuePathSchema = z.array(
  z.union([z.string(), z.number().int().nonnegative()]),
);
export const AgentConfigIssueSchema = z.strictObject({
  code: z.string().min(1),
  path: AgentConfigIssuePathSchema,
  message: z.string().min(1),
});
export type AgentConfigIssuePath = z.infer<typeof AgentConfigIssuePathSchema>;
export type AgentConfigIssue = z.infer<typeof AgentConfigIssueSchema>;

export class AgentConfigValidationError extends Error {
  override readonly name = "AgentConfigValidationError";
  readonly issues: readonly AgentConfigIssue[];

  constructor(issues: readonly AgentConfigIssue[]) {
    super("Agent behavior config validation failed");
    this.issues = issues;
  }
}

const SENSITIVE_PAYLOAD_KEYS = new Set([
  "apikey",
  "apisecret",
  "accesstoken",
  "refreshtoken",
  "authtoken",
  "sessiontoken",
  "bearertoken",
  "token",
  "secret",
  "secretkey",
  "clientsecret",
  "password",
  "passphrase",
  "privatekey",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "setcookie",
]);

function normalizedPayloadKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function isSensitivePayloadKey(key: string): boolean {
  const normalized = normalizedPayloadKey(key);
  if (SENSITIVE_PAYLOAD_KEYS.has(normalized)) return true;
  for (const suffix of ["id", "ref"]) {
    if (
      normalized.endsWith(suffix) &&
      SENSITIVE_PAYLOAD_KEYS.has(normalized.slice(0, -suffix.length))
    ) {
      return false;
    }
  }
  for (const suffix of ["value", "material", "payload"]) {
    if (
      normalized.endsWith(suffix) &&
      SENSITIVE_PAYLOAD_KEYS.has(normalized.slice(0, -suffix.length))
    ) {
      return true;
    }
  }
  return false;
}

function collectSensitivePayloadIssues(
  value: unknown,
  path: (string | number)[],
  issues: AgentConfigIssue[],
  ancestors: WeakSet<object>,
): void {
  if (value === null || typeof value !== "object") return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        collectSensitivePayloadIssues(entry, [...path, index], issues, ancestors);
      });
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      const entryPath = [...path, key];
      if (isSensitivePayloadKey(key)) {
        issues.push({
          code: "sensitive_field",
          path: entryPath,
          message: "Sensitive values are not allowed in agent behavior config",
        });
      } else {
        collectSensitivePayloadIssues(entry, entryPath, issues, ancestors);
      }
    }
  } finally {
    ancestors.delete(value);
  }
}

function safeIssuePath(path: readonly PropertyKey[]): (string | number)[] {
  return path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment));
}

function safeZodMessage(code: string): string {
  switch (code) {
    case "invalid_type":
      return "A required field is missing or has the wrong type";
    case "too_big":
      return "A field exceeds its allowed size";
    case "too_small":
      return "A field is below its allowed size";
    default:
      return "A configuration value failed validation";
  }
}

function zodIssues(error: z.ZodError): AgentConfigIssue[] {
  return error.issues.flatMap((issue): AgentConfigIssue[] => {
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({
        code: "unknown_key",
        path: [...safeIssuePath(issue.path), String(key)],
        message: "Unknown configuration field",
      }));
    }
    return [
      {
        code: issue.code,
        path: safeIssuePath(issue.path),
        message: safeZodMessage(issue.code),
      },
    ];
  });
}

export function parseAgentBehaviorConfig(input: unknown): AgentBehaviorConfigV1 {
  const sensitiveIssues: AgentConfigIssue[] = [];
  collectSensitivePayloadIssues(input, [], sensitiveIssues, new WeakSet());
  if (sensitiveIssues.length > 0) throw new AgentConfigValidationError(sensitiveIssues);

  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const schemaVersion = (input as Record<string, unknown>).schemaVersion;
    if (schemaVersion !== undefined && schemaVersion !== AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION) {
      throw new AgentConfigValidationError([
        {
          code: "unsupported_schema_version",
          path: ["schemaVersion"],
          message: "Unsupported agent behavior config schema version",
        },
      ]);
    }
  }

  const result = AgentBehaviorConfigV1Schema.safeParse(input);
  if (!result.success) throw new AgentConfigValidationError(zodIssues(result.error));
  return result.data;
}

export function createDefaultAgentBehaviorConfig(
  metadata: AgentBehaviorConfigMetadataInput = {},
): AgentBehaviorConfigV1 {
  return parseAgentBehaviorConfig({
    schemaVersion: AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION,
    metadata: {
      displayName: metadata.displayName ?? "",
      description: metadata.description ?? "",
      tags: [...(metadata.tags ?? [])],
    },
    instructions: {
      system: "",
      outputLanguage: null,
      style: "",
      boundaries: [],
      taskRules: [],
      role: "",
    },
    model: {
      mode: "inherit",
      provider: null,
      modelId: null,
      thinkingLevel: null,
      temperature: null,
      contextWindow: null,
      toolCalling: null,
      structuredOutput: null,
      multimodal: null,
      streaming: null,
      fallbackPolicy: "disabled",
    },
    capabilities: {
      builtinTools: BUILTIN_TOOL_NAMES.map((id) => ({ id, enabled: false })),
      skills: [],
      mcpServers: [],
      computerId: null,
    },
    memory: { mode: "disabled", policyRef: null },
    knowledge: { spaceId: null, ragConfigId: null, contextStrategy: "auto" },
    interaction: { replyMode: "chat", voiceId: null, autoSpeak: false, notifyOnFinish: true },
    advanced: {
      teamChat: { ambient: false, rules: "" },
      crossSpaceCommunication: true,
      dailyCheckIns: true,
      fleetManagement: true,
      webhook: { enabled: false },
    },
    safety: { requestedPermissions: [], approvalProfileRef: null, networkProfileRef: null },
  });
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalizeAgentBehaviorConfig(
  config: AgentBehaviorConfigV1,
): AgentBehaviorConfigV1 {
  const parsed = parseAgentBehaviorConfig(config);
  return {
    ...parsed,
    metadata: {
      ...parsed.metadata,
      tags: sortedStringSet(parsed.metadata.tags),
    },
    capabilities: {
      ...parsed.capabilities,
      builtinTools: [...parsed.capabilities.builtinTools].sort((left, right) =>
        compareStrings(left.id, right.id),
      ),
      skills: [...parsed.capabilities.skills].sort((left, right) =>
        compareStrings(left.skillId, right.skillId),
      ),
      mcpServers: parsed.capabilities.mcpServers
        .map((server) => ({
          ...server,
          allowedTools: sortedStringSet(server.allowedTools),
        }))
        .sort((left, right) => compareStrings(left.serverId, right.serverId)),
    },
    safety: {
      ...parsed.safety,
      requestedPermissions: sortedStringSet(parsed.safety.requestedPermissions),
    },
  };
}

export const AgentConfigCompatibilityStatusSchema = z.enum(["ok", "requires_review", "blocked"]);
export const AgentConfigCompatibilityIssueSchema = AgentConfigIssueSchema.extend({
  severity: z.enum(["review", "blocked"]),
});
export const AgentConfigCompatibilityReportSchema = z.strictObject({
  status: AgentConfigCompatibilityStatusSchema,
  issues: z.array(AgentConfigCompatibilityIssueSchema),
});
export type AgentConfigCompatibilityStatus = z.infer<typeof AgentConfigCompatibilityStatusSchema>;
export type AgentConfigCompatibilityIssue = z.infer<typeof AgentConfigCompatibilityIssueSchema>;
export type AgentConfigCompatibilityReport = z.infer<typeof AgentConfigCompatibilityReportSchema>;

export interface LegacyAgentSkillBinding {
  skillId: string;
  version?: string | null;
  source: AgentSkillSource;
  enabled?: boolean;
}

export interface LegacyMcpServerBinding {
  serverId: string;
  allowAllTools: boolean;
  allowedTools: unknown;
  availableTools?: readonly string[];
}

export interface LegacyAgentBehaviorSource {
  name: string;
  description: string;
  instructions: string;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  disabledBuiltinTools?: readonly string[];
  computerId?: string | null;
  memoryScope: string | null;
  voiceId: string | null;
  autoSpeak: boolean;
  notifyOnFinish: boolean;
  teamChatAmbientEnabled: boolean;
  teamChatRules: string;
  crossSpaceCommunication?: boolean;
  dailyCheckIns?: boolean;
  fleetManagement?: boolean;
  replyMode: string;
  webhookConfigured?: boolean;
  skills?: readonly LegacyAgentSkillBinding[];
  mcpServers?: readonly LegacyMcpServerBinding[];
  taughtSkills?: readonly unknown[];
}

function compatibilityReport(
  issues: AgentConfigCompatibilityIssue[],
): AgentConfigCompatibilityReport {
  return {
    status: issues.some((issue) => issue.severity === "blocked")
      ? "blocked"
      : issues.length > 0
        ? "requires_review"
        : "ok",
    issues,
  };
}

export function reviewAgentBehaviorConfig(
  config: AgentBehaviorConfigV1,
): AgentConfigCompatibilityReport {
  const parsed = parseAgentBehaviorConfig(config);
  const issues = parsed.capabilities.skills.flatMap(
    (skill, index): AgentConfigCompatibilityIssue[] =>
      skill.enabled && skill.version === null
        ? [
            {
              code: "floating_skill_version",
              path: ["capabilities", "skills", index, "version"],
              message: "An enabled skill has no content version and remains a floating dependency",
              severity: "review",
            },
          ]
        : [],
  );
  return compatibilityReport(issues);
}

function isToolList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((tool) => typeof tool === "string" && tool.length > 0 && tool.length <= 200)
  );
}

function sortedStringSet(tools: readonly string[]): string[] {
  return [...new Set(tools)].sort(compareStrings);
}

export function mapLegacyBotToBehaviorConfig(source: LegacyAgentBehaviorSource): {
  config: AgentBehaviorConfigV1;
  report: AgentConfigCompatibilityReport;
} {
  const issues: AgentConfigCompatibilityIssue[] = [];
  const defaults = createDefaultAgentBehaviorConfig({
    displayName: source.name,
    description: source.description,
  });
  const disabled = new Set<string>();
  for (const [index, id] of (source.disabledBuiltinTools ?? []).entries()) {
    if (isBuiltinToolName(id)) {
      disabled.add(id);
    } else {
      issues.push({
        code: "unknown_builtin_tool",
        path: ["disabledBuiltinTools", index],
        message: "An unknown legacy built-in tool requires review",
        severity: "review",
      });
    }
  }

  const hasProvider = source.modelProvider !== null;
  const hasModel = source.modelId !== null;
  const partialModelPin = hasProvider !== hasModel;
  if (partialModelPin) {
    issues.push({
      code: "partial_model_pin",
      path: ["model"],
      message: "A partial legacy model pin was cleared; select a complete model pin",
      severity: "blocked",
    });
  }

  let thinkingLevel: AgentBehaviorConfigV1["model"]["thinkingLevel"] = null;
  if (source.thinkingLevel !== null) {
    const parsed = ThinkingLevelSchema.safeParse(source.thinkingLevel);
    if (parsed.success) {
      thinkingLevel = parsed.data;
    } else {
      issues.push({
        code: "invalid_thinking_level",
        path: ["model", "thinkingLevel"],
        message: "An invalid legacy thinking level was cleared",
        severity: "blocked",
      });
    }
  }

  let memoryMode: AgentBehaviorConfigV1["memory"]["mode"] = "disabled";
  if (source.memoryScope !== null) {
    const parsed = MemoryScopeSchema.safeParse(source.memoryScope);
    if (parsed.success) {
      memoryMode = parsed.data;
    } else {
      issues.push({
        code: "invalid_memory_scope",
        path: ["memory", "mode"],
        message: "An invalid legacy memory scope was disabled",
        severity: "blocked",
      });
    }
  }

  let replyMode: AgentBehaviorConfigV1["interaction"]["replyMode"] = "chat";
  const parsedReplyMode = ReplyModeSchema.safeParse(source.replyMode);
  if (parsedReplyMode.success) {
    replyMode = parsedReplyMode.data;
  } else {
    issues.push({
      code: "invalid_reply_mode",
      path: ["interaction", "replyMode"],
      message: "An invalid legacy reply mode was reset to chat",
      severity: "blocked",
    });
  }

  const mcpServers = (source.mcpServers ?? []).map((binding, index) => {
    let allowedTools: string[] = [];
    if (binding.allowAllTools) {
      if (binding.availableTools === undefined) {
        issues.push({
          code: "mcp_allow_all_unresolved",
          path: ["capabilities", "mcpServers", index, "allowedTools"],
          message: "An unrestricted legacy MCP binding needs an explicit tool allowlist",
          severity: "blocked",
        });
      } else if (!isToolList(binding.availableTools)) {
        issues.push({
          code: "invalid_mcp_allowed_tools",
          path: ["capabilities", "mcpServers", index, "allowedTools"],
          message: "The available MCP tool list is invalid",
          severity: "blocked",
        });
      } else {
        allowedTools = sortedStringSet(binding.availableTools);
        issues.push({
          code: "mcp_allow_all_expanded",
          path: ["capabilities", "mcpServers", index, "allowedTools"],
          message: "Review the explicit allowlist expanded from a legacy MCP binding",
          severity: "review",
        });
      }
    } else if (isToolList(binding.allowedTools)) {
      allowedTools = sortedStringSet(binding.allowedTools);
    } else {
      issues.push({
        code: "invalid_mcp_allowed_tools",
        path: ["capabilities", "mcpServers", index, "allowedTools"],
        message: "An invalid legacy MCP allowlist was cleared",
        severity: "blocked",
      });
    }
    return { serverId: binding.serverId, allowedTools };
  });

  const skills = (source.skills ?? []).map((skill, index) => {
    const enabled = skill.enabled ?? true;
    const version = skill.version ?? null;
    if (enabled && version === null) {
      issues.push({
        code: "floating_skill_version",
        path: ["capabilities", "skills", index, "version"],
        message: "An enabled skill has no content version and remains a floating dependency",
        severity: "review",
      });
    }
    return {
      skillId: skill.skillId,
      version,
      source: skill.source,
      enabled,
    };
  });

  if ((source.taughtSkills?.length ?? 0) > 0) {
    issues.push({
      code: "taught_skills_require_review",
      path: ["capabilities", "skills"],
      message: "Taught skills are playbooks, not installed skill references",
      severity: "review",
    });
  }

  const config = canonicalizeAgentBehaviorConfig({
    ...defaults,
    instructions: { ...defaults.instructions, system: source.instructions },
    model: {
      ...defaults.model,
      mode: hasProvider && hasModel ? "pinned" : "inherit",
      provider: hasProvider && hasModel ? source.modelProvider : null,
      modelId: hasProvider && hasModel ? source.modelId : null,
      thinkingLevel,
    },
    capabilities: {
      builtinTools: BUILTIN_TOOL_NAMES.map((id) => ({ id, enabled: !disabled.has(id) })),
      skills,
      mcpServers,
      computerId: source.computerId ?? null,
    },
    memory: { mode: memoryMode, policyRef: null },
    interaction: {
      replyMode,
      voiceId: source.voiceId,
      autoSpeak: source.autoSpeak,
      notifyOnFinish: source.notifyOnFinish,
    },
    advanced: {
      teamChat: { ambient: source.teamChatAmbientEnabled, rules: source.teamChatRules },
      crossSpaceCommunication: source.crossSpaceCommunication ?? true,
      dailyCheckIns: source.dailyCheckIns ?? true,
      fleetManagement: source.fleetManagement ?? true,
      webhook: { enabled: source.webhookConfigured ?? false },
    },
  });

  return { config, report: compatibilityReport(issues) };
}

export const AGENT_BEHAVIOR_RESOURCE_KINDS = [
  "skill",
  "mcpServer",
  "computer",
  "memoryPolicy",
  "space",
  "ragConfig",
  "voice",
  "approvalProfile",
  "networkProfile",
] as const;
export type AgentBehaviorResourceKind = (typeof AGENT_BEHAVIOR_RESOURCE_KINDS)[number];
export interface AgentBehaviorResourceReference {
  kind: AgentBehaviorResourceKind;
  resourceId: string;
  path: AgentConfigIssuePath;
}

function resourceReferences(config: AgentBehaviorConfigV1): AgentBehaviorResourceReference[] {
  const references: AgentBehaviorResourceReference[] = [];
  config.capabilities.skills.forEach((skill, index) => {
    references.push({
      kind: "skill",
      resourceId: skill.skillId,
      path: ["capabilities", "skills", index, "skillId"],
    });
  });
  config.capabilities.mcpServers.forEach((server, index) => {
    references.push({
      kind: "mcpServer",
      resourceId: server.serverId,
      path: ["capabilities", "mcpServers", index, "serverId"],
    });
  });
  if (config.capabilities.computerId !== null) {
    references.push({
      kind: "computer",
      resourceId: config.capabilities.computerId,
      path: ["capabilities", "computerId"],
    });
  }
  if (config.memory.policyRef !== null) {
    references.push({
      kind: "memoryPolicy",
      resourceId: config.memory.policyRef,
      path: ["memory", "policyRef"],
    });
  }
  if (config.knowledge.spaceId !== null) {
    references.push({
      kind: "space",
      resourceId: config.knowledge.spaceId,
      path: ["knowledge", "spaceId"],
    });
  }
  if (config.knowledge.ragConfigId !== null) {
    references.push({
      kind: "ragConfig",
      resourceId: config.knowledge.ragConfigId,
      path: ["knowledge", "ragConfigId"],
    });
  }
  if (config.interaction.voiceId !== null) {
    references.push({
      kind: "voice",
      resourceId: config.interaction.voiceId,
      path: ["interaction", "voiceId"],
    });
  }
  if (config.safety.approvalProfileRef !== null) {
    references.push({
      kind: "approvalProfile",
      resourceId: config.safety.approvalProfileRef,
      path: ["safety", "approvalProfileRef"],
    });
  }
  if (config.safety.networkProfileRef !== null) {
    references.push({
      kind: "networkProfile",
      resourceId: config.safety.networkProfileRef,
      path: ["safety", "networkProfileRef"],
    });
  }
  return references;
}

export function agentBehaviorConfigResourceReferences(
  config: AgentBehaviorConfigV1,
): AgentBehaviorResourceReference[] {
  return resourceReferences(parseAgentBehaviorConfig(config));
}

export interface ValidateAgentBehaviorConfigResourcesOptions {
  spaceId: string;
  resolveSpaceId: (reference: {
    kind: AgentBehaviorResourceKind;
    resourceId: string;
  }) => string | null | undefined | Promise<string | null | undefined>;
}

export async function validateAgentBehaviorConfigResources(
  config: AgentBehaviorConfigV1,
  options: ValidateAgentBehaviorConfigResourcesOptions,
): Promise<AgentConfigCompatibilityReport> {
  const references = resourceReferences(parseAgentBehaviorConfig(config));
  const issues = await Promise.all(
    references.map(async (reference): Promise<AgentConfigCompatibilityIssue | null> => {
      const owningSpaceId = await options.resolveSpaceId({
        kind: reference.kind,
        resourceId: reference.resourceId,
      });
      if (owningSpaceId === null || owningSpaceId === undefined) {
        return {
          code: "resource_missing",
          path: reference.path,
          message: "Referenced resource is missing",
          severity: "blocked",
        };
      }
      if (owningSpaceId !== options.spaceId) {
        return {
          code: "resource_cross_space",
          path: reference.path,
          message: "Referenced resource belongs to a different space",
          severity: "blocked",
        };
      }
      return null;
    }),
  );
  return compatibilityReport(
    issues.filter((issue): issue is AgentConfigCompatibilityIssue => issue !== null),
  );
}
