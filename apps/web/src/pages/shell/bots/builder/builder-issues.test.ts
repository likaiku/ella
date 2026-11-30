import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { panelIssues } from "./builder-issues";

const base: AgentBehaviorConfigV1 = {
  schemaVersion: 1,
  instructions: { system: "Help the team" },
  model: { mode: "inherit" },
  capabilities: {
    builtinTools: [{ id: "web_search", enabled: true }],
    skills: [],
    mcpServers: [],
  },
  memory: { mode: "existing-policy" },
  interaction: {},
  safety: { requestedPermissions: [] },
  metadata: { displayName: "Ada", description: "", tags: [] },
};

describe("panelIssues", () => {
  it("reports nothing for a valid config", () => {
    expect(panelIssues(base)).toEqual({});
  });

  it("gives an instruction issue to the instructions panel", () => {
    const config = structuredClone(base);
    config.instructions.system = "Use {{secret}}";
    expect(panelIssues(config)).toEqual({
      instructions: "Instructions must not contain template interpolation or secret references",
    });
  });

  it("gives a model issue to the model panel", () => {
    const config = structuredClone(base);
    config.model = { mode: "pinned", modelId: "model-1" };
    expect(panelIssues(config).model).toBe("A pinned model requires a provider");
  });

  it("gives a computer issue to the computer panel", () => {
    const config = structuredClone(base);
    config.capabilities.computer = { enabled: true };
    expect(panelIssues(config).computer).toBe("An enabled computer requires a computerId");
  });

  it("keeps the first issue per panel", () => {
    const config = structuredClone(base);
    config.metadata.tags = ["ops", "ops"];
    config.metadata.displayName = "";
    expect(panelIssues(config).identity).toContain("Too small");
  });
});
