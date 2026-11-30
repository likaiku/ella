import type { ConnectorTool } from "@ella/adapter-kit";
import type { CompiledAgentConfig } from "@ella/contracts";
import { BUILTIN_TOOL_NAMES } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  applyCompiledAgentConfig,
  filterCompiledConnectorTools,
  resolveRunComputer,
} from "./run-assembly-compiled-config.js";
import type { RunRecords } from "./run-assembly-records.js";

const compiled: CompiledAgentConfig = {
  schemaVersion: 1,
  botId: "bot",
  revisionId: "revision",
  configDigest: "a".repeat(64),
  compiledDigest: "b".repeat(64),
  instructions: { system: "Published instructions" },
  model: {
    provider: "provider",
    modelId: "model",
    thinkingLevel: "high",
    capabilities: ["tool-calling"],
  },
  tools: { builtinTools: ["read_file"], disabledBuiltinTools: ["write_file"] },
  skills: [{ skillId: "skill-1", status: "RESOLVED" }],
  mcpServers: [{ serverId: "server-1", allowedTools: ["echo"], status: "RESOLVED" }],
  computer: { computerId: "computer-1", provider: "provider", status: "RESOLVED" },
  memory: { scope: "configured-policy" },
  interaction: { replyMode: "messages", autoSpeak: true, voiceId: "voice-1", notifyOnFinish: true },
};

function records(): RunRecords {
  return {
    bot: {
      id: "bot",
      name: "Legacy name",
      instructions: "Legacy instructions",
      modelProvider: "legacy",
      modelId: "legacy-model",
      thinkingLevel: "low",
      disabledBuiltinTools: ["legacy"],
      computerId: "legacy-computer",
      replyMode: "chat",
      autoSpeak: false,
      voiceId: null,
      notifyOnFinish: false,
      memoryScope: "shared",
    },
    savedSkills: [{ id: "skill-1" }, { id: "skill-2" }],
    agentSkills: [{ id: "skill-1" }, { id: "skill-2" }],
  } as unknown as RunRecords;
}

describe("compiled agent runtime configuration", () => {
  it("uses the published revision instead of mutable legacy bot settings", () => {
    const result = applyCompiledAgentConfig(records(), compiled);
    expect(result.bot).toMatchObject({
      name: "Legacy name",
      instructions: "Published instructions",
      modelProvider: "provider",
      modelId: "model",
      thinkingLevel: "high",
      disabledBuiltinTools: expect.arrayContaining(["write_file", "shell", "message_user"]),
      computerId: "computer-1",
      replyMode: "messages",
      autoSpeak: true,
      voiceId: "voice-1",
      notifyOnFinish: true,
    });
    expect(result.savedSkills.map(({ id }) => id)).toEqual(["skill-1"]);
    expect(result.agentSkills.map(({ id }) => id)).toEqual(["skill-1"]);
    expect(result.bot.disabledBuiltinTools).not.toContain("read_file");
    expect(result.bot.disabledBuiltinTools).toHaveLength(BUILTIN_TOOL_NAMES.length - 1);
  });

  it("loads the published computer instead of the mutable bot's stale relation", async () => {
    const current = applyCompiledAgentConfig(records(), compiled);
    const load = vi.fn(async (id: string) => ({ id, kind: "docker" }));
    await expect(resolveRunComputer(current, load as never)).resolves.toMatchObject({
      id: "computer-1",
    });
    expect(load).toHaveBeenCalledWith("computer-1");
  });

  it("exposes only MCP tools authorized by the compiled server allowlists", () => {
    const tools = [
      {
        name: "echo",
        manifest: { provenance: { source: "mcp", serverId: "server-1", toolName: "echo" } },
      },
      {
        name: "write",
        manifest: { provenance: { source: "mcp", serverId: "server-1", toolName: "write" } },
      },
      {
        name: "integration",
        manifest: {
          provenance: { source: "integration", integrationId: "app", toolName: "integration" },
        },
      },
    ] as ConnectorTool[];
    expect(filterCompiledConnectorTools(tools, compiled)).toEqual([tools[0]]);
  });

  it("keeps the bot's stored memory policy under existing-policy", () => {
    const result = applyCompiledAgentConfig(records(), {
      ...compiled,
      memory: { scope: "existing-policy" },
    });
    expect(result.bot.memoryScope).toBe("shared");
  });

  it("uses the published memory policy and disables memory when it says so", () => {
    expect(applyCompiledAgentConfig(records(), compiled).bot.memoryScope).toBe("configured-policy");
    expect(
      applyCompiledAgentConfig(records(), { ...compiled, memory: { scope: "disabled" } }).bot
        .memoryScope,
    ).toBe("disabled");
  });
});
