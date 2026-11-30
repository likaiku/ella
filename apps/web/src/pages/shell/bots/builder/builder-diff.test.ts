import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { configEquals } from "./builder-config";
import { diffConfig, permissionWidening } from "./builder-diff";

const base: AgentBehaviorConfigV1 = {
  schemaVersion: 1,
  instructions: { system: "Help the team", responseStyle: "Brief", language: "en" },
  model: { mode: "inherit" },
  capabilities: {
    builtinTools: [
      { id: "web_search", enabled: true },
      { id: "code_execution", enabled: false },
    ],
    skills: [{ skillId: "skill-1", required: true }],
    mcpServers: [{ serverId: "server-1", allowedTools: ["search"], required: true }],
    computer: { enabled: false },
  },
  memory: { mode: "existing-policy" },
  interaction: { replyMode: "chat", autoSpeak: false, notifyOnFinish: true },
  safety: { requestedPermissions: ["bot:run"] },
  metadata: { displayName: "Ada", description: "Helper", tags: ["ops"] },
};

function changed(update: (config: AgentBehaviorConfigV1) => AgentBehaviorConfigV1) {
  return update(structuredClone(base));
}

describe("diffConfig", () => {
  it("reports nothing for equal configs regardless of key order", () => {
    const reordered = JSON.parse(canonical(base)) as AgentBehaviorConfigV1;
    expect(diffConfig(base, reordered)).toEqual([]);
  });

  it("reports a changed instruction", () => {
    const after = changed((config) => {
      config.instructions.system = "New instructions";
      return config;
    });
    expect(diffConfig(base, after)).toEqual([
      { path: "instructions.system", before: "Help the team", after: "New instructions" },
    ]);
  });

  it("keys capability arrays by their identity field", () => {
    const after = changed((config) => {
      config.capabilities.builtinTools[1]!.enabled = true;
      config.capabilities.skills.push({ skillId: "skill-2", required: false });
      config.capabilities.mcpServers[0]!.allowedTools = ["search", "write"];
      return config;
    });
    expect(diffConfig(base, after)).toEqual([
      {
        path: "capabilities.builtinTools.code_execution.enabled",
        before: false,
        after: true,
      },
      {
        path: "capabilities.mcpServers.server-1.allowedTools",
        before: ["search"],
        after: ["search", "write"],
      },
      {
        path: "capabilities.skills.skill-2",
        before: undefined,
        after: { skillId: "skill-2", required: false },
      },
    ]);
  });

  it("compares plain lists as a whole", () => {
    const after = changed((config) => {
      config.metadata.tags = ["ops", "research"];
      return config;
    });
    expect(diffConfig(base, after)).toEqual([
      { path: "metadata.tags", before: ["ops"], after: ["ops", "research"] },
    ]);
  });

  it("reports an added and a removed capability as whole entries", () => {
    const after = changed((config) => {
      config.capabilities.mcpServers.push({
        serverId: "server-2",
        allowedTools: ["read"],
        required: true,
      });
      config.capabilities.skills = [];
      return config;
    });
    expect(diffConfig(base, after)).toEqual([
      {
        path: "capabilities.mcpServers.server-2",
        before: undefined,
        after: { serverId: "server-2", allowedTools: ["read"], required: true },
      },
      {
        path: "capabilities.skills.skill-1",
        before: { skillId: "skill-1", required: true },
        after: undefined,
      },
    ]);
  });
});

describe("permissionWidening", () => {
  it("finds nothing when the draft narrows or leaves permissions alone", () => {
    const after = changed((config) => {
      config.capabilities.builtinTools[0]!.enabled = false;
      config.capabilities.mcpServers[0]!.allowedTools = [];
      config.safety.requestedPermissions = [];
      return config;
    });
    expect(permissionWidening(base, after)).toEqual([]);
  });

  it("lists every addition that asks for more", () => {
    const after = changed((config) => {
      config.safety.requestedPermissions.push("tool:execute");
      config.capabilities.computer = { enabled: true, computerId: "computer-1" };
      config.capabilities.builtinTools[1]!.enabled = true;
      config.capabilities.skills.push({ skillId: "skill-2", required: true });
      config.capabilities.mcpServers[0]!.allowedTools = ["search", "write"];
      config.capabilities.mcpServers.push({
        serverId: "server-2",
        allowedTools: ["read"],
        required: true,
      });
      return config;
    });
    expect(permissionWidening(base, after).map(({ path }) => path)).toEqual([
      "safety.requestedPermissions.tool:execute",
      "capabilities.computer.enabled",
      "capabilities.builtinTools.code_execution.enabled",
      "capabilities.skills.skill-2",
      "capabilities.mcpServers.server-1.allowedTools",
      "capabilities.mcpServers.server-2",
    ]);
  });

  it("treats a first configuration as widening only where it grants something", () => {
    const fresh = changed((config) => {
      config.capabilities.computer = undefined;
      config.capabilities.builtinTools = [];
      config.capabilities.skills = [];
      config.capabilities.mcpServers = [];
      config.safety.requestedPermissions = [];
      return config;
    });
    expect(permissionWidening(null, fresh)).toEqual([]);
    expect(permissionWidening(null, base).map(({ path }) => path)).toEqual([
      "safety.requestedPermissions.bot:run",
      "capabilities.builtinTools.web_search.enabled",
      "capabilities.skills.skill-1",
      "capabilities.mcpServers.server-1",
    ]);
  });
});

describe("configEquals", () => {
  it("ignores key order", () => {
    expect(configEquals({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
  });

  it("notices list order and values", () => {
    expect(configEquals({ tags: ["a", "b"] }, { tags: ["b", "a"] })).toBe(false);
    expect(configEquals({ value: 1 }, { value: 2 })).toBe(false);
  });
});

function canonical(value: unknown): string {
  return JSON.stringify(sort(value));
}

function sort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sort(entry)]),
    );
  }
  return value;
}
