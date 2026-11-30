import type {
  AgentBehaviorConfigV1,
  CompileInput,
  DependencyResolveContext,
  ResolvedDependency,
} from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { compileAgentConfig } from "./agent-config-compiler.js";
import type { AgentDependencyReader, AgentDependencyReadResult } from "./agent-config-resolver.js";

const config: AgentBehaviorConfigV1 = {
  schemaVersion: 1,
  instructions: { system: "Help with the account." },
  model: { mode: "pinned", provider: "provider", modelId: "model", thinkingLevel: "high" },
  capabilities: { builtinTools: [{ id: "read", enabled: true }], skills: [], mcpServers: [] },
  memory: { mode: "existing-policy" },
  interaction: { replyMode: "messages", autoSpeak: false },
  safety: { requestedPermissions: [] },
  metadata: { displayName: "Test bot", description: "", tags: [] },
};
const input: CompileInput = {
  botId: "bot-1",
  revisionId: "revision-1",
  spaceId: "space-1",
  actorUserId: "user-1",
  config,
};

function reader(): AgentDependencyReader {
  return {
    read: async (
      _context: DependencyResolveContext,
      dependency,
    ): Promise<AgentDependencyReadResult> => {
      const metadata: Record<string, unknown> = {
        MODEL: {
          provider: "provider",
          modelId: "model",
          thinkingLevels: ["high"],
          capabilities: ["tool-calling"],
        },
        BUILTIN_TOOL: {},
        SKILL: { name: "Skill", version: "1.0.0", digest: "a".repeat(64) },
        MCP_SERVER: { name: "MCP", revision: 2, allowedTools: ["search"] },
        COMPUTER: { provider: "computer-provider" },
        VOICE: {},
        MEMORY: { scope: "space" },
      }[dependency.type];
      const entry: ResolvedDependency = {
        dependencyId: dependency.id,
        type: dependency.type,
        resourceId: dependency.resourceId,
        status: "RESOLVED",
        ...(dependency.type === "SKILL" ? { resourceDigest: "a".repeat(64) } : {}),
        metadata,
      };
      return { dependency: entry, issues: [] };
    },
  };
}

const options = { checkedAt: "2026-11-30T00:00:00.000Z" };

describe("compileAgentConfig", () => {
  it("compiles valid configuration into a deterministic execution snapshot", async () => {
    const first = await compileAgentConfig(input, reader(), options);
    const second = await compileAgentConfig(input, reader(), options);
    expect(first.status).toBe("READY");
    expect(first.compiledConfig?.tools).toEqual({
      builtinTools: ["read"],
      disabledBuiltinTools: [],
    });
    expect(first.compiledConfig?.model.capabilities).toEqual(["tool-calling"]);
    expect(first).toEqual(second);
  });

  it("changes the compiled digest when configuration changes", async () => {
    const first = await compileAgentConfig(input, reader(), options);
    const changed = await compileAgentConfig(
      { ...input, config: { ...config, instructions: { system: "Different instructions." } } },
      reader(),
      options,
    );
    expect(changed.compiledConfig?.compiledDigest).not.toBe(first.compiledConfig?.compiledDigest);
    expect(changed.compiledConfig?.configDigest).not.toBe(first.compiledConfig?.configDigest);
  });

  it("rejects an input whose stored digest does not match", async () => {
    const result = await compileAgentConfig(input, reader(), {
      ...options,
      expectedConfigDigest: "b".repeat(64),
    });
    expect(result.status).toBe("BLOCKED");
    expect(result.report.issues[0]?.code).toBe("CONFIG_DIGEST_MISMATCH");
  });

  it("returns a schema report instead of throwing for invalid stored configuration", async () => {
    const result = await compileAgentConfig(
      { ...input, config: { ...config, schemaVersion: 2 } } as unknown as CompileInput,
      reader(),
      options,
    );
    expect(result.status).toBe("BLOCKED");
    expect(result.report.issues[0]?.category).toBe("SCHEMA");
  });

  it("blocks missing required dependencies and omits missing optional ones", async () => {
    const required = await compileAgentConfig(
      {
        ...input,
        config: {
          ...config,
          capabilities: { ...config.capabilities, skills: [{ skillId: "skill", required: true }] },
        },
      },
      {
        read: async (context, dependency) =>
          dependency.type === "SKILL"
            ? {
                dependency: {
                  dependencyId: dependency.id,
                  type: dependency.type,
                  resourceId: dependency.resourceId,
                  status: "MISSING",
                },
                issues: [],
              }
            : reader().read(context, dependency),
      },
      options,
    );
    expect(required.status).toBe("BLOCKED");
    expect(required.compiledConfig).toBeUndefined();

    const optionalConfig = structuredClone(config);
    optionalConfig.capabilities.skills = [{ skillId: "skill", required: false }];
    const optional = await compileAgentConfig(
      { ...input, config: optionalConfig },
      {
        read: async (context, dependency) =>
          dependency.type === "SKILL"
            ? {
                dependency: {
                  dependencyId: dependency.id,
                  type: dependency.type,
                  resourceId: dependency.resourceId,
                  status: "MISSING",
                },
                issues: [],
              }
            : reader().read(context, dependency),
      },
      options,
    );
    expect(optional.status).toBe("WARNING");
    expect(optional.compiledConfig?.skills).toEqual([]);
  });

  it("blocks a required skill with no trustworthy version or digest", async () => {
    const withSkill = structuredClone(config);
    withSkill.capabilities.skills = [{ skillId: "skill", required: true }];
    const result = await compileAgentConfig(
      { ...input, config: withSkill },
      {
        read: async (context, dependency) => {
          const result = await reader().read(context, dependency);
          if (dependency.type === "SKILL") {
            delete result.dependency.resourceDigest;
            result.dependency.metadata = { name: "Skill" };
          }
          return result;
        },
      },
      options,
    );
    expect(result.status).toBe("BLOCKED");
    expect(result.report.issues.some(({ code }) => code === "SKILL_UNVERSIONED")).toBe(true);
  });
});
