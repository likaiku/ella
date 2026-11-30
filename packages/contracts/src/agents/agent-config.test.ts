import { describe, expect, it } from "vitest";
import type { AgentBehaviorConfigV1 } from "./agent-config.js";
import {
  AgentBehaviorConfigV1Schema,
  CompileReportSchema,
  DependencyResolveResultSchema,
  PreflightResultSchema,
} from "./agent-config.js";

function validConfig(): AgentBehaviorConfigV1 {
  return {
    schemaVersion: 1,
    instructions: {
      system: "Answer using the workspace knowledge.",
      responseStyle: "Concise",
      language: "en",
    },
    model: { mode: "inherit", fallbackPolicy: "disabled" },
    capabilities: {
      builtinTools: [{ id: "web.search", enabled: false }],
      skills: [{ skillId: "skill_support", required: true }],
      mcpServers: [{ serverId: "mcp_crm", allowedTools: ["read_contact"], required: true }],
    },
    memory: { mode: "existing-policy" },
    interaction: { replyMode: "thread", autoSpeak: false, notifyOnFinish: true },
    safety: { requestedPermissions: ["space:read"] },
    metadata: {
      displayName: "Support",
      description: "Answers support questions",
      tags: ["support"],
    },
  };
}

describe("AgentBehaviorConfigV1Schema", () => {
  it("accepts a complete v1 configuration", () => {
    expect(AgentBehaviorConfigV1Schema.parse(validConfig())).toEqual(validConfig());
  });

  it("rejects unknown fields instead of silently dropping them", () => {
    const config = { ...validConfig(), unexpected: true };
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("requires provider and model when the model is pinned", () => {
    const config = validConfig();
    config.model = { mode: "pinned" };
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("rejects a pinned provider or model on inherited model configuration", () => {
    const config = validConfig();
    config.model = { mode: "inherit", provider: "provider_1", modelId: "model_1" };
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("requires a computer id when the computer capability is enabled", () => {
    const config = validConfig();
    config.capabilities.computer = { enabled: true };
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("requires a policy reference for configured memory", () => {
    const config = validConfig();
    config.memory = { mode: "configured" };
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("rejects duplicate dependency ids", () => {
    const config = validConfig();
    config.capabilities.skills.push({ skillId: "skill_support", required: false });
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("rejects unsafe instruction interpolation", () => {
    const config = validConfig();
    config.instructions.system = "Use {{secret.token}} in the answer";
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });

  it("rejects malformed skill digests", () => {
    const config = validConfig();
    config.capabilities.skills[0]!.expectedDigest = "not-a-digest";
    expect(AgentBehaviorConfigV1Schema.safeParse(config).success).toBe(false);
  });
});

describe("DependencyResolveResultSchema", () => {
  it("keeps resolved and unresolved resources separate", () => {
    const result = {
      resolved: [
        {
          dependencyId: "model",
          type: "MODEL",
          resourceId: "model_1",
          status: "RESOLVED",
        },
      ],
      unresolved: [],
      report: [],
    };
    expect(DependencyResolveResultSchema.parse(result)).toEqual(result);
  });
});

describe("PreflightResultSchema", () => {
  it("only allows publishing a ready or warning report", () => {
    const report = CompileReportSchema.parse({
      status: "READY",
      total: 0,
      errorCount: 0,
      warningCount: 0,
      issues: [],
      checkedAt: "2026-11-30T00:00:00.000Z",
    });
    expect(PreflightResultSchema.parse({ status: "READY", canPublish: true, report })).toEqual({
      status: "READY",
      canPublish: true,
      report,
    });
    expect(
      PreflightResultSchema.safeParse({ status: "BLOCKED", canPublish: true, report }).success,
    ).toBe(false);
  });
});

describe("CompileReportSchema", () => {
  it("accepts a structured report", () => {
    const report = {
      status: "WARNING" as const,
      total: 1,
      errorCount: 0,
      warningCount: 1,
      issues: [
        {
          code: "SKILL_UNVERSIONED",
          severity: "WARNING" as const,
          category: "SKILL" as const,
          message: "Skill has no content version",
          resourceId: "skill_support",
          autoFixable: false,
        },
      ],
      checkedAt: "2026-11-30T00:00:00.000Z",
    };
    expect(CompileReportSchema.parse(report)).toEqual(report);
  });

  it("rejects inconsistent status and error counts", () => {
    const report = {
      status: "READY" as const,
      total: 1,
      errorCount: 1,
      warningCount: 0,
      issues: [
        {
          code: "SKILL_NOT_FOUND",
          severity: "ERROR" as const,
          category: "SKILL" as const,
          message: "Skill does not exist",
          autoFixable: false,
        },
      ],
      checkedAt: "2026-11-30T00:00:00.000Z",
    };
    expect(CompileReportSchema.safeParse(report).success).toBe(false);
  });
});
