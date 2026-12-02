import { describe, expect, it } from "vitest";
import type { AgentBehaviorConfigV1, LegacyAgentBehaviorSource } from "./agent-behavior-config.js";
import {
  AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION,
  AgentConfigValidationError,
  agentBehaviorConfigResourceReferences,
  canonicalizeAgentBehaviorConfig,
  createDefaultAgentBehaviorConfig,
  mapLegacyBotToBehaviorConfig,
  parseAgentBehaviorConfig,
  validateAgentBehaviorConfigResources,
} from "./agent-behavior-config.js";
import { BUILTIN_TOOL_NAMES } from "./builtin-tools.js";

function validationIssues(input: unknown) {
  try {
    parseAgentBehaviorConfig(input);
  } catch (error) {
    if (error instanceof AgentConfigValidationError) return error.issues;
    throw error;
  }
  throw new Error("Expected agent behavior config validation to fail");
}

function legacySource(
  overrides: Partial<LegacyAgentBehaviorSource> = {},
): LegacyAgentBehaviorSource {
  return {
    name: "Legacy agent",
    description: "Legacy description",
    instructions: "Follow the existing instructions",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    disabledBuiltinTools: [],
    computerId: null,
    memoryScope: null,
    voiceId: null,
    autoSpeak: false,
    notifyOnFinish: true,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    crossSpaceCommunication: true,
    dailyCheckIns: true,
    fleetManagement: true,
    replyMode: "chat",
    webhookConfigured: false,
    ...overrides,
  };
}

function configWithResources(): AgentBehaviorConfigV1 {
  const config = createDefaultAgentBehaviorConfig();
  return {
    ...config,
    capabilities: {
      ...config.capabilities,
      skills: [{ skillId: "skill-1", version: "rev-1", source: "user", enabled: true }],
      mcpServers: [{ serverId: "mcp-1", allowedTools: ["read_resource"] }],
      computerId: "computer-1",
    },
    memory: { mode: "isolated", policyRef: "memory-policy-1" },
    knowledge: {
      spaceId: "space-1",
      ragConfigId: "rag-1",
      contextStrategy: "auto",
    },
    interaction: { ...config.interaction, voiceId: "voice-1" },
    safety: {
      requestedPermissions: [],
      approvalProfileRef: "approval-1",
      networkProfileRef: "network-1",
    },
  };
}

describe("AgentBehaviorConfigV1Schema", () => {
  it("parses a complete default config with fail-closed capabilities and preferences", () => {
    const config = createDefaultAgentBehaviorConfig({
      displayName: "Research agent",
      description: "Researches a topic",
      tags: ["research"],
    });

    expect(parseAgentBehaviorConfig(config)).toEqual(config);
    expect(config.schemaVersion).toBe(AGENT_BEHAVIOR_CONFIG_SCHEMA_VERSION);
    expect(config.schemaVersion).toBe(1);
    expect(config.metadata).toEqual({
      displayName: "Research agent",
      description: "Researches a topic",
      tags: ["research"],
    });
    expect(config.model).toMatchObject({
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
    });
    expect(config.capabilities.builtinTools).toHaveLength(BUILTIN_TOOL_NAMES.length);
    expect(config.capabilities.builtinTools.every((tool) => !tool.enabled)).toBe(true);
    expect(config.memory).toEqual({ mode: "disabled", policyRef: null });
    expect(config.advanced.webhook).toEqual({ enabled: false });
  });

  it("rejects unsupported versions and unknown keys at every strict object boundary", () => {
    const config = createDefaultAgentBehaviorConfig();

    expect(validationIssues({ ...config, schemaVersion: 2 })).toEqual([
      expect.objectContaining({
        code: "unsupported_schema_version",
        path: ["schemaVersion"],
      }),
    ]);
    expect(validationIssues({ ...config, mystery: true })).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "unknown_key", path: ["mystery"] })]),
    );
    expect(
      validationIssues({
        ...config,
        instructions: { ...config.instructions, mystery: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unknown_key",
          path: ["instructions", "mystery"],
        }),
      ]),
    );
  });

  it("rejects nested sensitive keys without leaking their values, but not instruction prose", () => {
    const secretValue = "never-print-this-value";
    const config = createDefaultAgentBehaviorConfig();
    let thrown: unknown;
    try {
      parseAgentBehaviorConfig({
        ...config,
        unknownEnvelope: { nested: { accessToken: secretValue } },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AgentConfigValidationError);
    const error = thrown as AgentConfigValidationError;
    expect(error.issues).toEqual([
      expect.objectContaining({
        code: "sensitive_field",
        path: ["unknownEnvelope", "nested", "accessToken"],
      }),
    ]);
    expect(JSON.stringify(error.issues)).not.toContain(secretValue);
    expect(error.message).not.toContain(secretValue);

    expect(
      parseAgentBehaviorConfig({
        ...config,
        instructions: {
          ...config.instructions,
          system: "Explain how a user can rotate a password or accessToken safely",
        },
      }).instructions.system,
    ).toContain("password or accessToken");
  });

  it("rejects sensitive payload value variants recursively without leaking values", () => {
    const config = createDefaultAgentBehaviorConfig();
    const sensitiveValue = "do-not-leak-payload-variant";

    for (const key of [
      "secretValue",
      "tokenValue",
      "credentialPayload",
      "apiKeyValue",
      "privateKeyMaterial",
    ]) {
      const issues = validationIssues({
        ...config,
        unknownEnvelope: { items: [{ [key]: sensitiveValue }] },
      });

      expect(issues).toEqual([
        expect.objectContaining({
          code: "sensitive_field",
          path: ["unknownEnvelope", "items", 0, key],
        }),
      ]);
      expect(JSON.stringify(issues)).not.toContain(sensitiveValue);
    }
  });

  it("allows benign secret reference ids to reach normal strict validation", () => {
    const config = createDefaultAgentBehaviorConfig();

    for (const key of ["credentialId", "secretRef", "webhookSecretId"]) {
      expect(validationIssues({ ...config, [key]: "reference-only" })).toEqual([
        expect.objectContaining({ code: "unknown_key", path: [key] }),
      ]);
    }
  });

  it("rejects duplicate resource ids", () => {
    const config = createDefaultAgentBehaviorConfig();
    const issues = validationIssues({
      ...config,
      capabilities: {
        ...config.capabilities,
        skills: [
          { skillId: "skill-1", version: "one", source: "user", enabled: true },
          { skillId: "skill-1", version: "two", source: "user", enabled: true },
        ],
      },
    });

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["capabilities", "skills", 1, "skillId"] }),
      ]),
    );
  });
});

describe("canonicalizeAgentBehaviorConfig", () => {
  it("sorts only declared unordered collections and leaves semantic order and inputs untouched", () => {
    const config = createDefaultAgentBehaviorConfig({ tags: ["zeta", "alpha"] });
    const input: AgentBehaviorConfigV1 = {
      ...config,
      instructions: {
        ...config.instructions,
        boundaries: ["first boundary", "second boundary"],
        taskRules: ["first rule", "second rule"],
      },
      capabilities: {
        ...config.capabilities,
        builtinTools: [
          { id: "shell", enabled: false },
          { id: "ask_user", enabled: true },
        ],
        skills: [
          { skillId: "skill-z", version: "2", source: "user", enabled: true },
          { skillId: "skill-a", version: "1", source: "builtin", enabled: false },
        ],
        mcpServers: [
          { serverId: "server-z", allowedTools: ["write", "read"] },
          { serverId: "server-a", allowedTools: ["search", "fetch"] },
        ],
      },
      safety: { ...config.safety, requestedPermissions: ["write", "read"] },
    };
    const before = JSON.stringify(input);

    const canonical = canonicalizeAgentBehaviorConfig(input);

    expect(canonical.metadata.tags).toEqual(["alpha", "zeta"]);
    expect(canonical.capabilities.builtinTools.map((tool) => tool.id)).toEqual([
      "ask_user",
      "shell",
    ]);
    expect(canonical.capabilities.skills.map((skill) => skill.skillId)).toEqual([
      "skill-a",
      "skill-z",
    ]);
    expect(canonical.capabilities.mcpServers.map((server) => server.serverId)).toEqual([
      "server-a",
      "server-z",
    ]);
    expect(canonical.capabilities.mcpServers[0]?.allowedTools).toEqual(["fetch", "search"]);
    expect(canonical.capabilities.mcpServers[1]?.allowedTools).toEqual(["read", "write"]);
    expect(canonical.safety.requestedPermissions).toEqual(["read", "write"]);
    expect(canonical.instructions.boundaries).toEqual(["first boundary", "second boundary"]);
    expect(canonical.instructions.taskRules).toEqual(["first rule", "second rule"]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("deduplicates unordered sets during canonicalization", () => {
    const config = createDefaultAgentBehaviorConfig({ tags: ["beta", "alpha"] });
    const withDuplicates: AgentBehaviorConfigV1 = {
      ...config,
      metadata: { ...config.metadata, tags: ["beta", "alpha", "beta"] },
      capabilities: {
        ...config.capabilities,
        mcpServers: [{ serverId: "server-1", allowedTools: ["write", "read", "write"] }],
      },
      safety: { ...config.safety, requestedPermissions: ["write", "read", "write"] },
    };
    const withoutDuplicates: AgentBehaviorConfigV1 = {
      ...config,
      capabilities: {
        ...config.capabilities,
        mcpServers: [{ serverId: "server-1", allowedTools: ["read", "write"] }],
      },
      safety: { ...config.safety, requestedPermissions: ["read", "write"] },
    };

    const canonical = canonicalizeAgentBehaviorConfig(withDuplicates);
    expect(canonical).toEqual(canonicalizeAgentBehaviorConfig(withoutDuplicates));
    expect(canonical.metadata.tags).toEqual(["alpha", "beta"]);
    expect(canonical.capabilities.mcpServers[0]?.allowedTools).toEqual(["read", "write"]);
    expect(canonical.safety.requestedPermissions).toEqual(["read", "write"]);
  });

  it("keeps ordered instruction arrays significant", () => {
    const config = createDefaultAgentBehaviorConfig();
    const first = {
      ...config,
      instructions: { ...config.instructions, taskRules: ["one", "two"] },
    };
    const reordered = {
      ...config,
      instructions: { ...config.instructions, taskRules: ["two", "one"] },
    };

    expect(canonicalizeAgentBehaviorConfig(first)).not.toEqual(
      canonicalizeAgentBehaviorConfig(reordered),
    );
  });
});

describe("mapLegacyBotToBehaviorConfig", () => {
  it("maps every legacy behavior field, including advanced behavior", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        name: "Operations agent",
        description: "Coordinates operations",
        instructions: "Coordinate carefully",
        modelProvider: "opaque-provider",
        modelId: "opaque-model",
        thinkingLevel: "high",
        disabledBuiltinTools: ["shell"],
        computerId: "computer-1",
        memoryScope: "shared",
        voiceId: "voice-1",
        autoSpeak: true,
        notifyOnFinish: false,
        teamChatAmbientEnabled: true,
        teamChatRules: "Respond only when mentioned",
        crossSpaceCommunication: false,
        dailyCheckIns: false,
        fleetManagement: false,
        replyMode: "messages",
        webhookConfigured: true,
        skills: [{ skillId: "skill-1", version: "rev-7", source: "plugin", enabled: false }],
        mcpServers: [
          {
            serverId: "server-1",
            allowAllTools: false,
            allowedTools: ["write", "read"],
          },
        ],
      }),
    );

    expect(result.report).toEqual({ status: "ok", issues: [] });
    expect(result.config.metadata).toEqual({
      displayName: "Operations agent",
      description: "Coordinates operations",
      tags: [],
    });
    expect(result.config.instructions.system).toBe("Coordinate carefully");
    expect(result.config.model).toMatchObject({
      mode: "pinned",
      provider: "opaque-provider",
      modelId: "opaque-model",
      thinkingLevel: "high",
      fallbackPolicy: "disabled",
    });
    expect(result.config.capabilities.computerId).toBe("computer-1");
    expect(result.config.capabilities.builtinTools).toHaveLength(BUILTIN_TOOL_NAMES.length);
    expect(
      result.config.capabilities.builtinTools.find((tool) => tool.id === "shell")?.enabled,
    ).toBe(false);
    expect(
      result.config.capabilities.builtinTools.find((tool) => tool.id === "ask_user")?.enabled,
    ).toBe(true);
    expect(result.config.capabilities.skills).toEqual([
      { skillId: "skill-1", version: "rev-7", source: "plugin", enabled: false },
    ]);
    expect(result.config.capabilities.mcpServers).toEqual([
      { serverId: "server-1", allowedTools: ["read", "write"] },
    ]);
    expect(result.config.memory).toEqual({ mode: "shared", policyRef: null });
    expect(result.config.interaction).toEqual({
      replyMode: "messages",
      voiceId: "voice-1",
      autoSpeak: true,
      notifyOnFinish: false,
    });
    expect(result.config.advanced).toEqual({
      teamChat: { ambient: true, rules: "Respond only when mentioned" },
      crossSpaceCommunication: false,
      dailyCheckIns: false,
      fleetManagement: false,
      webhook: { enabled: true },
    });
  });

  it("maps null memory to disabled and known disabled builtins to the complete explicit list", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({ disabledBuiltinTools: ["ask_user"] }),
    );

    expect(result.config.memory.mode).toBe("disabled");
    expect(result.config.capabilities.builtinTools).toHaveLength(BUILTIN_TOOL_NAMES.length);
    expect(result.config.capabilities.builtinTools.find((tool) => tool.id === "ask_user")).toEqual({
      id: "ask_user",
      enabled: false,
    });
  });

  it("reports an unknown disabled builtin for review without inventing a new tool", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({ disabledBuiltinTools: ["shell", "retired_legacy_tool"] }),
    );

    expect(result.report.status).toBe("requires_review");
    expect(result.report.issues).toEqual([
      expect.objectContaining({ code: "unknown_builtin_tool", severity: "review" }),
    ]);
    expect(result.config.capabilities.builtinTools).toHaveLength(BUILTIN_TOOL_NAMES.length);
    const builtinIds: readonly string[] = result.config.capabilities.builtinTools.map(
      (tool) => tool.id,
    );
    expect(builtinIds).not.toContain("retired_legacy_tool");
  });

  it("fails closed with a schema-valid inherited model when a legacy pin is partial", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({ modelProvider: "provider-without-model", modelId: null }),
    );

    expect(result.report.status).toBe("blocked");
    expect(result.report.issues).toEqual([
      expect.objectContaining({
        code: "partial_model_pin",
        path: ["model"],
        severity: "blocked",
      }),
    ]);
    expect(result.config.model).toMatchObject({ mode: "inherit", provider: null, modelId: null });
    expect(parseAgentBehaviorConfig(result.config)).toEqual(result.config);
  });

  it("expands allow-all MCP bindings only from an available tool list and requires review", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        mcpServers: [
          {
            serverId: "server-1",
            allowAllTools: true,
            allowedTools: [],
            availableTools: ["write", "read"],
          },
        ],
      }),
    );

    expect(result.report.status).toBe("requires_review");
    expect(result.report.issues).toEqual([
      expect.objectContaining({ code: "mcp_allow_all_expanded", severity: "review" }),
    ]);
    expect(result.config.capabilities.mcpServers).toEqual([
      { serverId: "server-1", allowedTools: ["read", "write"] },
    ]);
  });

  it("blocks allow-all MCP bindings without an available tool list and grants no tools", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        mcpServers: [{ serverId: "server-1", allowAllTools: true, allowedTools: ["stale-tool"] }],
      }),
    );

    expect(result.report.status).toBe("blocked");
    expect(result.report.issues).toEqual([
      expect.objectContaining({ code: "mcp_allow_all_unresolved", severity: "blocked" }),
    ]);
    expect(result.config.capabilities.mcpServers).toEqual([
      { serverId: "server-1", allowedTools: [] },
    ]);
    expect(parseAgentBehaviorConfig(result.config)).toEqual(result.config);
  });

  it("blocks an invalid explicit MCP allowlist instead of coercing it", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        mcpServers: [
          {
            serverId: "server-1",
            allowAllTools: false,
            allowedTools: "read",
          },
        ],
      }),
    );

    expect(result.report.status).toBe("blocked");
    expect(result.report.issues).toEqual([
      expect.objectContaining({ code: "invalid_mcp_allowed_tools", severity: "blocked" }),
    ]);
    expect(result.config.capabilities.mcpServers[0]?.allowedTools).toEqual([]);
  });

  it("marks enabled skills without a content version as floating for review", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        skills: [
          { skillId: "floating-enabled", source: "user", enabled: true },
          { skillId: "floating-disabled", source: "user", enabled: false, version: null },
        ],
      }),
    );

    expect(result.report.status).toBe("requires_review");
    expect(result.report.issues).toEqual([
      expect.objectContaining({
        code: "floating_skill_version",
        path: ["capabilities", "skills", 0, "version"],
        severity: "review",
      }),
    ]);
    expect(
      result.config.capabilities.skills.find((skill) => skill.skillId === "floating-enabled"),
    ).toMatchObject({ version: null, enabled: true });
    expect(
      result.config.capabilities.skills.find((skill) => skill.skillId === "floating-disabled"),
    ).toMatchObject({ version: null, enabled: false });
    expect(parseAgentBehaviorConfig(result.config)).toEqual(result.config);
  });

  it("blocks invalid persisted enum strings with safe schema-valid defaults", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({
        thinkingLevel: "persisted-invalid-thinking",
        memoryScope: "persisted-invalid-memory",
        replyMode: "persisted-invalid-reply",
      }),
    );

    expect(result.report.status).toBe("blocked");
    expect(result.report.issues).toHaveLength(3);
    expect(result.report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "invalid_thinking_level",
          path: ["model", "thinkingLevel"],
          severity: "blocked",
        }),
        expect.objectContaining({
          code: "invalid_memory_scope",
          path: ["memory", "mode"],
          severity: "blocked",
        }),
        expect.objectContaining({
          code: "invalid_reply_mode",
          path: ["interaction", "replyMode"],
          severity: "blocked",
        }),
      ]),
    );
    expect(result.config.model.thinkingLevel).toBeNull();
    expect(result.config.memory.mode).toBe("disabled");
    expect(result.config.interaction.replyMode).toBe("chat");
    expect(parseAgentBehaviorConfig(result.config)).toEqual(result.config);
  });

  it("does not turn taught skills into installed skills", () => {
    const result = mapLegacyBotToBehaviorConfig(
      legacySource({ taughtSkills: [{ id: "taught-1", goal: "Demonstrate a workflow" }] }),
    );

    expect(result.report.status).toBe("requires_review");
    expect(result.report.issues).toEqual([
      expect.objectContaining({ code: "taught_skills_require_review", severity: "review" }),
    ]);
    expect(result.config.capabilities.skills).toEqual([]);
  });
});

describe("agent behavior resource validation", () => {
  it("enumerates all owned resource references and accepts same-space resources", async () => {
    const config = configWithResources();
    const references = agentBehaviorConfigResourceReferences(config);

    expect(references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "skill", resourceId: "skill-1" }),
        expect.objectContaining({ kind: "mcpServer", resourceId: "mcp-1" }),
        expect.objectContaining({ kind: "computer", resourceId: "computer-1" }),
        expect.objectContaining({ kind: "memoryPolicy", resourceId: "memory-policy-1" }),
        expect.objectContaining({ kind: "space", resourceId: "space-1" }),
        expect.objectContaining({ kind: "ragConfig", resourceId: "rag-1" }),
        expect.objectContaining({ kind: "voice", resourceId: "voice-1" }),
        expect.objectContaining({ kind: "approvalProfile", resourceId: "approval-1" }),
        expect.objectContaining({ kind: "networkProfile", resourceId: "network-1" }),
      ]),
    );
    await expect(
      validateAgentBehaviorConfigResources(config, {
        spaceId: "space-1",
        resolveSpaceId: async () => "space-1",
      }),
    ).resolves.toEqual({ status: "ok", issues: [] });
  });

  it("returns blocked structured issues for missing and cross-space resources", async () => {
    const config = createDefaultAgentBehaviorConfig();
    const withInvalidResources: AgentBehaviorConfigV1 = {
      ...config,
      capabilities: {
        ...config.capabilities,
        skills: [{ skillId: "missing-skill", version: "1", source: "user", enabled: true }],
        computerId: "other-space-computer",
      },
    };

    const report = await validateAgentBehaviorConfigResources(withInvalidResources, {
      spaceId: "space-1",
      resolveSpaceId: ({ resourceId }) => {
        if (resourceId === "missing-skill") return null;
        if (resourceId === "other-space-computer") return "space-2";
        return "space-1";
      },
    });

    expect(report.status).toBe("blocked");
    expect(report.issues).toEqual(
      expect.arrayContaining([
        {
          code: "resource_missing",
          path: ["capabilities", "skills", 0, "skillId"],
          message: "Referenced resource is missing",
          severity: "blocked",
        },
        {
          code: "resource_cross_space",
          path: ["capabilities", "computerId"],
          message: "Referenced resource belongs to a different space",
          severity: "blocked",
        },
      ]),
    );
  });
});
