import { createHash } from "node:crypto";
import type { AgentBehaviorConfigV1, LegacyAgentBehaviorSource } from "@ella/contracts";
import {
  createDefaultAgentBehaviorConfig,
  mapLegacyBotToBehaviorConfig,
  parseAgentBehaviorConfig,
} from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  agentBehaviorConfigCanonicalJson,
  agentBehaviorConfigDigest,
} from "./agent-behavior-config.js";

function collectionConfig(): AgentBehaviorConfigV1 {
  const config = createDefaultAgentBehaviorConfig({
    displayName: "Stable agent",
    tags: ["zeta", "alpha"],
  });
  return {
    ...config,
    capabilities: {
      ...config.capabilities,
      builtinTools: [
        { id: "shell", enabled: false },
        { id: "ask_user", enabled: true },
      ],
      skills: [
        { skillId: "skill-z", version: "2", source: "user", enabled: true },
        { skillId: "skill-a", version: "1", source: "user", enabled: true },
      ],
      mcpServers: [
        { serverId: "server-z", allowedTools: ["write", "read"] },
        { serverId: "server-a", allowedTools: ["search", "fetch"] },
      ],
    },
    safety: { ...config.safety, requestedPermissions: ["write", "read"] },
  };
}

describe("agentBehaviorConfigCanonicalJson", () => {
  it("is stable across key order and unordered set order or duplicate entries", () => {
    const left = collectionConfig();
    const right: AgentBehaviorConfigV1 = {
      schemaVersion: left.schemaVersion,
      safety: {
        requestedPermissions: ["read", "write", "read"],
        networkProfileRef: left.safety.networkProfileRef,
        approvalProfileRef: left.safety.approvalProfileRef,
      },
      model: left.model,
      metadata: {
        tags: ["alpha", "zeta", "alpha"],
        displayName: left.metadata.displayName,
        description: left.metadata.description,
      },
      memory: left.memory,
      knowledge: left.knowledge,
      interaction: left.interaction,
      instructions: left.instructions,
      capabilities: {
        skills: [...left.capabilities.skills].reverse(),
        mcpServers: [
          { serverId: "server-a", allowedTools: ["fetch", "search", "fetch"] },
          { serverId: "server-z", allowedTools: ["read", "write", "read"] },
        ],
        computerId: left.capabilities.computerId,
        builtinTools: [...left.capabilities.builtinTools].reverse(),
      },
      advanced: left.advanced,
    };

    expect(agentBehaviorConfigCanonicalJson(right)).toBe(agentBehaviorConfigCanonicalJson(left));
    expect(agentBehaviorConfigDigest(right)).toBe(agentBehaviorConfigDigest(left));
  });

  it("keeps ordered semantic arrays significant in canonical JSON and digest", () => {
    const config = createDefaultAgentBehaviorConfig();
    const first = {
      ...config,
      instructions: { ...config.instructions, boundaries: ["first", "second"] },
    };
    const reordered = {
      ...config,
      instructions: { ...config.instructions, boundaries: ["second", "first"] },
    };

    expect(agentBehaviorConfigCanonicalJson(first)).not.toBe(
      agentBehaviorConfigCanonicalJson(reordered),
    );
    expect(agentBehaviorConfigDigest(first)).not.toBe(agentBehaviorConfigDigest(reordered));
  });

  it("matches an independently hashed literal canonical JSON vector", () => {
    const defaultConfig = createDefaultAgentBehaviorConfig({ displayName: "Vector" });
    const config: AgentBehaviorConfigV1 = {
      ...defaultConfig,
      capabilities: { ...defaultConfig.capabilities, builtinTools: [] },
    };
    const literalCanonicalJson =
      '{"advanced":{"crossSpaceCommunication":true,"dailyCheckIns":true,"fleetManagement":true,"teamChat":{"ambient":false,"rules":""},"webhook":{"enabled":false}},"capabilities":{"builtinTools":[],"computerId":null,"mcpServers":[],"skills":[]},"instructions":{"boundaries":[],"outputLanguage":null,"role":"","style":"","system":"","taskRules":[]},"interaction":{"autoSpeak":false,"notifyOnFinish":true,"replyMode":"chat","voiceId":null},"knowledge":{"contextStrategy":"auto","ragConfigId":null,"spaceId":null},"memory":{"mode":"disabled","policyRef":null},"metadata":{"description":"","displayName":"Vector","tags":[]},"model":{"contextWindow":null,"fallbackPolicy":"disabled","mode":"inherit","modelId":null,"multimodal":null,"provider":null,"streaming":null,"structuredOutput":null,"temperature":null,"thinkingLevel":null,"toolCalling":null},"safety":{"approvalProfileRef":null,"networkProfileRef":null,"requestedPermissions":[]},"schemaVersion":1}';
    const expectedDigest = `sha256:${createHash("sha256").update(literalCanonicalJson).digest("hex")}`;

    expect(agentBehaviorConfigCanonicalJson(config)).toBe(literalCanonicalJson);
    expect(agentBehaviorConfigDigest(config)).toBe(expectedDigest);
    expect(agentBehaviorConfigDigest(config)).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});

describe("legacy mapper digest integration", () => {
  it("canonicalizes and digests even a blocked mapper result for later repair", () => {
    const source: LegacyAgentBehaviorSource = {
      name: "Repairable agent",
      description: "",
      instructions: "Keep existing behavior reviewable",
      modelProvider: "partial-provider",
      modelId: null,
      thinkingLevel: null,
      disabledBuiltinTools: ["retired_tool"],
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
      mcpServers: [{ serverId: "server-1", allowAllTools: true, allowedTools: ["stale-tool"] }],
      taughtSkills: [{ id: "taught-1" }],
    };

    const result = mapLegacyBotToBehaviorConfig(source);
    const canonicalJson = agentBehaviorConfigCanonicalJson(result.config);

    expect(result.report.status).toBe("blocked");
    expect(parseAgentBehaviorConfig(JSON.parse(canonicalJson))).toEqual(result.config);
    expect(agentBehaviorConfigDigest(result.config)).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});
