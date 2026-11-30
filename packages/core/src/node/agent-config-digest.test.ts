import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { agentConfigDigest, canonicalAgentConfigJson } from "./agent-config-digest.js";

function config(): AgentBehaviorConfigV1 {
  return {
    schemaVersion: 1,
    instructions: { system: "Be helpful" },
    model: { mode: "inherit" },
    capabilities: { builtinTools: [], skills: [], mcpServers: [] },
    memory: { mode: "disabled" },
    interaction: {},
    safety: { requestedPermissions: [] },
    metadata: { displayName: "Agent", description: "", tags: [] },
  };
}

describe("agentConfigDigest", () => {
  it("is stable across object key order", () => {
    const first = config();
    const second = {
      metadata: first.metadata,
      safety: first.safety,
      interaction: first.interaction,
      memory: first.memory,
      capabilities: first.capabilities,
      model: first.model,
      instructions: first.instructions,
      schemaVersion: first.schemaVersion,
    } as AgentBehaviorConfigV1;

    expect(agentConfigDigest(first)).toBe(agentConfigDigest(second));
    expect(agentConfigDigest(first)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("changes when meaningful configuration changes", () => {
    const first = config();
    const second = config();
    second.instructions.system = "Be concise";

    expect(agentConfigDigest(first)).not.toBe(agentConfigDigest(second));
  });

  it("produces canonical JSON without whitespace", () => {
    expect(canonicalAgentConfigJson(config())).toBe(
      '{"capabilities":{"builtinTools":[],"mcpServers":[],"skills":[]},"instructions":{"system":"Be helpful"},"interaction":{},"memory":{"mode":"disabled"},"metadata":{"description":"","displayName":"Agent","tags":[]},"model":{"mode":"inherit"},"safety":{"requestedPermissions":[]},"schemaVersion":1}',
    );
  });
});
