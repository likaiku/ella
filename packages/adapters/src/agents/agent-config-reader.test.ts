import type { AgentDependency, DependencyResolveContext } from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { createAgentDependencyReader } from "./agent-config-reader.js";

const context: DependencyResolveContext = {
  botId: "bot-1",
  revisionId: "revision-1",
  spaceId: "space-1",
  actorUserId: "user-1",
};
const skill: AgentDependency = {
  id: "skill:skill-1",
  type: "SKILL",
  resourceId: "skill-1",
  required: true,
  resolutionMode: "FLOATING",
};

function readerFor(prisma: object, options: Record<string, unknown> = {}) {
  return createAgentDependencyReader({
    prisma: prisma as PrismaClient,
    secretStore: { load: vi.fn() },
    authorize: vi.fn(async () => true),
    ...options,
  });
}

describe("createAgentDependencyReader", () => {
  it("never reveals a skill from another space", async () => {
    const findFirst = vi.fn(async () => null);
    const result = await readerFor({ agentSkill: { findFirst } }).read(context, skill);
    expect(result.dependency.status).toBe("MISSING");
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "skill-1",
          userId: "user-1",
          OR: expect.any(Array),
        }),
      }),
    );
  });

  it("hashes skill content without returning it as dependency metadata", async () => {
    const result = await readerFor({
      agentSkill: {
        findFirst: vi.fn(async () => ({
          id: "skill-1",
          name: "Skill",
          content: "secret skill body",
        })),
      },
    }).read(context, skill);
    expect(result.dependency.status).toBe("RESOLVED");
    expect(result.dependency.resourceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(result)).not.toContain("secret skill body");
  });

  it("blocks MCP allow-all assignments instead of widening the requested scope", async () => {
    const result = await readerFor({
      mcpServer: {
        findFirst: vi.fn(async () => ({
          id: "server-1",
          name: "MCP",
          revision: 1,
          enabled: true,
          allBots: false,
          healthStatus: "ok",
        })),
      },
      botMcpServer: { findFirst: vi.fn(async () => ({ allowAllTools: true, allowedTools: [] })) },
    }).read(context, {
      id: "mcp:server-1",
      type: "MCP_SERVER",
      resourceId: "server-1",
      required: true,
      resolutionMode: "FLOATING",
      config: { allowedTools: ["search"] },
    });
    expect(result.dependency.status).toBe("INCOMPATIBLE");
    expect(result.issues[0]?.code).toBe("MCP_ALLOW_ALL_REQUIRES_REVIEW");
  });

  it("blocks an errored computer and never grants OS or network authority", async () => {
    const result = await readerFor({
      computer: {
        findFirst: vi.fn(async () => ({ id: "computer-1", kind: "fake", state: "error" })),
      },
    }).read(context, {
      id: "computer",
      type: "COMPUTER",
      resourceId: "computer-1",
      required: true,
      resolutionMode: "PINNED",
    });
    expect(result.dependency.status).toBe("DISABLED");
    expect(result.dependency.metadata).toBeUndefined();
  });

  it("denies a computer when the policy engine refuses computer use", async () => {
    const result = await readerFor(
      {
        computer: {
          findFirst: vi.fn(async () => ({ id: "computer-1", kind: "fake", state: "stopped" })),
        },
      },
      { authorize: vi.fn(async () => false) },
    ).read(context, {
      id: "computer",
      type: "COMPUTER",
      resourceId: "computer-1",
      required: true,
      resolutionMode: "PINNED",
    });
    expect(result.dependency.status).toBe("FORBIDDEN");
    expect(result.dependency.metadata).toBeUndefined();
  });
});
