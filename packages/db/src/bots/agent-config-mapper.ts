import type { AgentBehaviorConfigV1, CompileIssue } from "@ella/contracts";
import {
  AgentBehaviorConfigV1Schema,
  BUILTIN_TOOL_NAMES,
  canonicalPiProviderId,
} from "@ella/contracts";

export interface LegacyBotConfigInput {
  name: string;
  description: string;
  instructions: string;
  modelProvider?: string | null;
  modelId?: string | null;
  thinkingLevel?: string | null;
  disabledBuiltinTools?: readonly string[];
  computerId?: string | null;
  memoryScope?: string | null;
  autoSpeak?: boolean | null;
  voiceId?: string | null;
  notifyOnFinish?: boolean | null;
  replyMode?: string | null;
  skills?: Array<{ skillId: string; required?: boolean }>;
  mcpServers?: Array<{
    serverId: string;
    allowedTools: string[];
    required?: boolean;
  }>;
}

export interface LegacyBotConfigMapping {
  config: AgentBehaviorConfigV1;
  issues: CompileIssue[];
}

export function mapLegacyBotConfig(bot: LegacyBotConfigInput): LegacyBotConfigMapping {
  const issues: CompileIssue[] = [];
  const disabled = new Set(bot.disabledBuiltinTools ?? []);
  for (const tool of disabled) {
    if (!BUILTIN_TOOL_NAMES.includes(tool as (typeof BUILTIN_TOOL_NAMES)[number])) {
      issues.push({
        code: "LEGACY_BUILTIN_TOOL_UNKNOWN",
        severity: "WARNING",
        category: "COMPATIBILITY",
        message: "A disabled built-in tool is no longer available",
        path: "capabilities.builtinTools",
        resourceId: tool,
        autoFixable: true,
      });
    }
  }

  let model: AgentBehaviorConfigV1["model"] = { mode: "inherit" };
  if (bot.modelProvider && bot.modelId) {
    model = {
      mode: "pinned",
      provider: canonicalPiProviderId(bot.modelProvider),
      modelId: bot.modelId,
      ...(bot.thinkingLevel ? { thinkingLevel: bot.thinkingLevel } : {}),
    };
  } else if (bot.modelProvider || bot.modelId) {
    issues.push({
      code: "LEGACY_MODEL_PIN_INCOMPLETE",
      severity: "WARNING",
      category: "COMPATIBILITY",
      message: "The legacy model pin is incomplete and will inherit the current model policy",
      path: "model",
      autoFixable: false,
    });
  }

  return {
    config: AgentBehaviorConfigV1Schema.parse({
      schemaVersion: 1,
      instructions: {
        system: bot.instructions,
        ...(bot.replyMode === "messages" ? { responseStyle: "Reply in the message list." } : {}),
      },
      model,
      capabilities: {
        builtinTools: BUILTIN_TOOL_NAMES.map((id) => ({ id, enabled: !disabled.has(id) })),
        skills: (bot.skills ?? []).map(({ skillId, required }) => ({
          skillId,
          required: required ?? true,
        })),
        mcpServers: (bot.mcpServers ?? []).map(({ serverId, allowedTools, required }) => ({
          serverId,
          allowedTools,
          required: required ?? true,
        })),
        ...(bot.computerId ? { computer: { enabled: true, computerId: bot.computerId } } : {}),
      },
      memory: { mode: "existing-policy" },
      interaction: {
        replyMode: bot.replyMode === "messages" ? "messages" : "chat",
        autoSpeak: bot.autoSpeak ?? false,
        ...(bot.voiceId ? { voiceId: bot.voiceId } : {}),
        notifyOnFinish: bot.notifyOnFinish ?? true,
      },
      safety: { requestedPermissions: [] },
      metadata: {
        displayName: bot.name,
        description: bot.description,
        tags: [],
      },
    }),
    issues,
  };
}
