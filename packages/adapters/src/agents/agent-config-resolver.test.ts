import type {
  AgentDependency,
  CompileIssue,
  DependencyResolveContext,
  ResolvedDependency,
} from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { resolveAgentDependencies } from "./agent-config-resolver.js";

const context: DependencyResolveContext = {
  botId: "bot-1",
  revisionId: "revision-1",
  spaceId: "space-1",
  actorUserId: "user-1",
};

function dependency(overrides: Partial<AgentDependency> = {}): AgentDependency {
  return {
    id: "model-1",
    type: "MODEL",
    resourceId: "provider/model",
    required: true,
    resolutionMode: "PINNED",
    ...overrides,
  };
}

function readerFor(entries: Map<string, ResolvedDependency>) {
  return {
    read: async (_context: DependencyResolveContext, entry: AgentDependency) => ({
      dependency: entries.get(entry.id) ?? {
        dependencyId: entry.id,
        type: entry.type,
        resourceId: entry.resourceId,
        status: "MISSING" as const,
      },
      issues: [] as CompileIssue[],
    }),
  };
}

describe("resolveAgentDependencies", () => {
  it("keeps resolved and unresolved snapshots separate and preserves order", async () => {
    const result = await resolveAgentDependencies(
      context,
      [dependency({ id: "a" }), dependency({ id: "b" }), dependency({ id: "c" })],
      readerFor(
        new Map([
          [
            "a",
            { dependencyId: "a", type: "MODEL", resourceId: "provider/model", status: "RESOLVED" },
          ],
          [
            "b",
            { dependencyId: "b", type: "MODEL", resourceId: "provider/model", status: "FORBIDDEN" },
          ],
          [
            "c",
            { dependencyId: "c", type: "MODEL", resourceId: "provider/model", status: "RESOLVED" },
          ],
        ]),
      ),
    );
    expect(result.resolved.map((entry) => entry.dependencyId)).toEqual(["a", "c"]);
    expect(result.unresolved.map((entry) => entry.status)).toEqual(["FORBIDDEN"]);
  });

  it("blocks a required resource but only warns for an optional one", async () => {
    const result = await resolveAgentDependencies(
      context,
      [dependency({ id: "required" }), dependency({ id: "optional", required: false })],
      readerFor(
        new Map([
          [
            "required",
            {
              dependencyId: "required",
              type: "MODEL",
              resourceId: "provider/model",
              status: "MISSING",
            },
          ],
          [
            "optional",
            {
              dependencyId: "optional",
              type: "MODEL",
              resourceId: "provider/model",
              status: "MISSING",
            },
          ],
        ]),
      ),
    );
    expect(result.report.map(({ severity }) => severity)).toEqual(["ERROR", "WARNING"]);
  });

  it("rejects a digest mismatch instead of silently replacing a pinned resource", async () => {
    const result = await resolveAgentDependencies(
      context,
      [dependency({ type: "SKILL", config: { expectedDigest: "a".repeat(64) } })],
      {
        read: async (_context, entry) => ({
          dependency: {
            dependencyId: entry.id,
            type: entry.type,
            resourceId: entry.resourceId,
            status: "RESOLVED",
            resourceDigest: "b".repeat(64),
          },
          issues: [],
        }),
      },
    );
    expect(result.resolved).toHaveLength(0);
    expect(result.unresolved[0]?.status).toBe("REVOKED");
    expect(result.report[0]?.code).toBe("DEPENDENCY_DIGEST_MISMATCH");
  });

  it("drops resource metadata from denied resources", async () => {
    const result = await resolveAgentDependencies(context, [dependency()], {
      read: async (_context, entry) => ({
        dependency: {
          dependencyId: entry.id,
          type: entry.type,
          resourceId: entry.resourceId,
          status: "FORBIDDEN",
          metadata: { name: "private-resource" },
        },
        issues: [],
      }),
    });
    expect(result.unresolved[0]?.metadata).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private-resource");
  });
});
