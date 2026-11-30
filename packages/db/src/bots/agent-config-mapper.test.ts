import { BUILTIN_TOOL_NAMES } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { mapLegacyBotConfig } from "./agent-config-mapper.js";

describe("mapLegacyBotConfig", () => {
  it("maps existing bot behavior into the v1 contract", () => {
    const result = mapLegacyBotConfig({
      name: "Support",
      description: "Support agent",
      instructions: "Answer support questions",
      modelProvider: "provider_1",
      modelId: "model_1",
      thinkingLevel: "high",
      disabledBuiltinTools: ["shell"],
      computerId: "computer_1",
      memoryScope: "shared",
      autoSpeak: true,
      voiceId: "voice_1",
      notifyOnFinish: false,
      replyMode: "messages",
      skills: [{ skillId: "skill_1", required: true }],
      mcpServers: [{ serverId: "mcp_1", allowedTools: ["read"], required: true }],
    });

    expect(result.config).toMatchObject({
      schemaVersion: 1,
      instructions: { system: "Answer support questions" },
      model: { mode: "pinned", provider: "provider_1", modelId: "model_1", thinkingLevel: "high" },
      capabilities: {
        computer: { enabled: true, computerId: "computer_1" },
        skills: [{ skillId: "skill_1", required: true }],
        mcpServers: [{ serverId: "mcp_1", allowedTools: ["read"], required: true }],
      },
      memory: { mode: "existing-policy" },
      interaction: {
        replyMode: "messages",
        autoSpeak: true,
        voiceId: "voice_1",
        notifyOnFinish: false,
      },
      metadata: { displayName: "Support", description: "Support agent", tags: [] },
    });
    expect(result.config.capabilities.builtinTools).toHaveLength(BUILTIN_TOOL_NAMES.length);
    expect(result.config.capabilities.builtinTools.find(({ id }) => id === "shell")).toEqual({
      id: "shell",
      enabled: false,
    });
    expect(result.issues).toEqual([]);
  });

  it("inherits the model when only half of a legacy pin is present", () => {
    const result = mapLegacyBotConfig({
      name: "Agent",
      description: "",
      instructions: "",
      modelProvider: "provider_1",
      modelId: null,
      disabledBuiltinTools: [],
    });

    expect(result.config.model).toEqual({ mode: "inherit" });
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "LEGACY_MODEL_PIN_INCOMPLETE", severity: "WARNING" }),
    ]);
  });

  it("reports disabled tools that no longer exist without copying them into the config", () => {
    const result = mapLegacyBotConfig({
      name: "Agent",
      description: "",
      instructions: "",
      disabledBuiltinTools: ["removed_tool"],
    });

    expect(result.config.capabilities.builtinTools.some(({ id }) => id === "removed_tool")).toBe(
      false,
    );
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "LEGACY_BUILTIN_TOOL_UNKNOWN", severity: "WARNING" }),
    ]);
  });
});
