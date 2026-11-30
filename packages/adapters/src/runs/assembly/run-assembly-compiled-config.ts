import type { ConnectorTool } from "@ella/adapter-kit";
import type { CompiledAgentConfig } from "@ella/contracts";
import { BUILTIN_TOOL_NAMES } from "@ella/contracts";
import type { RunRecords } from "./run-assembly-records.js";

export function applyCompiledAgentConfig(
  records: RunRecords,
  compiled: CompiledAgentConfig,
): RunRecords {
  const skillIds = new Set(
    compiled.skills.filter(({ status }) => status === "RESOLVED").map(({ skillId }) => skillId),
  );
  const enabledTools = new Set(compiled.tools.builtinTools);
  return {
    ...records,
    compiledConfig: compiled,
    bot: {
      ...records.bot,
      instructions: compiled.instructions.system,
      modelProvider: compiled.model.provider,
      modelId: compiled.model.modelId,
      thinkingLevel: compiled.model.thinkingLevel ?? null,
      disabledBuiltinTools: BUILTIN_TOOL_NAMES.filter((name) => !enabledTools.has(name)),
      computerId: compiled.computer?.computerId ?? null,
      replyMode: compiled.interaction.replyMode,
      autoSpeak: compiled.interaction.autoSpeak,
      voiceId: compiled.interaction.voiceId ?? null,
      ...(compiled.interaction.notifyOnFinish === undefined
        ? {}
        : { notifyOnFinish: compiled.interaction.notifyOnFinish }),
      // "existing-policy" keeps the bot's stored policy; only a chosen policy replaces it.
      memoryScope:
        compiled.memory.scope === "existing-policy"
          ? records.bot.memoryScope
          : compiled.memory.scope,
    },
    savedSkills: records.savedSkills.filter(({ id }) => skillIds.has(id)),
    agentSkills: records.agentSkills.filter(({ id }) => skillIds.has(id)),
  };
}

export async function resolveRunComputer(
  records: RunRecords,
  load: (id: string) => Promise<RunRecords["bot"]["computer"]>,
) {
  const compiled = records.compiledConfig;
  if (!compiled) return records.bot.computer;
  if (!compiled.computer) return null;
  return load(compiled.computer.computerId);
}

export function filterCompiledConnectorTools(
  tools: ConnectorTool[],
  compiled: CompiledAgentConfig,
): ConnectorTool[] {
  const allowed = new Map(
    compiled.mcpServers
      .filter(({ status }) => status === "RESOLVED")
      .map(({ serverId, allowedTools }) => [serverId, new Set(allowedTools)]),
  );
  return tools.filter((tool) => {
    const provenance = tool.manifest?.provenance;
    if (provenance?.source !== "mcp") return false;
    return allowed.get(provenance.serverId)?.has(provenance.toolName) ?? false;
  });
}
