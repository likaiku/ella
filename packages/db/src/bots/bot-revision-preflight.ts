import type {
  AgentBehaviorConfigV1,
  AgentBehaviorResourceKind,
  AgentConfigCompatibilityReport,
} from "@ella/contracts";
import {
  agentBehaviorConfigResourceReferences,
  reviewAgentBehaviorConfig,
  validateAgentBehaviorConfigResources,
} from "@ella/contracts";
import type { Prisma, PrismaClient } from "../database/client.js";
import { availableInSpace } from "../spaces/availability.js";

type Db = PrismaClient | Prisma.TransactionClient;
type Scope = { spaceId: string; botOwnerUserId: string };

function resourceKey(kind: AgentBehaviorResourceKind, resourceId: string): string {
  return `${kind}:${resourceId}`;
}

async function resolveResourceSpaceId(
  db: Db,
  scope: Scope,
  kind: AgentBehaviorResourceKind,
  resourceId: string,
): Promise<string | null> {
  switch (kind) {
    case "skill": {
      const skill = await db.agentSkill.findFirst({
        where: {
          id: resourceId,
          ...availableInSpace({ spaceId: scope.spaceId, userId: scope.botOwnerUserId }),
        },
        select: { id: true },
      });
      return skill ? scope.spaceId : null;
    }
    case "mcpServer": {
      const server = await db.mcpServer.findFirst({
        where: {
          id: resourceId,
          enabled: true,
          ...availableInSpace({ spaceId: scope.spaceId, userId: scope.botOwnerUserId }),
        },
        select: { id: true },
      });
      return server ? scope.spaceId : null;
    }
    case "computer": {
      const computer = await db.computer.findFirst({
        where: { id: resourceId, spaceId: scope.spaceId },
        select: { id: true },
      });
      return computer ? scope.spaceId : null;
    }
    case "space": {
      const space = await db.space.findFirst({
        where: { id: resourceId },
        select: { id: true },
      });
      return space?.id === scope.spaceId ? scope.spaceId : null;
    }
    case "memoryPolicy":
    case "ragConfig":
    case "voice":
    case "approvalProfile":
    case "networkProfile":
      return null;
  }
}

/** Resolves every reference against current database state; no provider or network calls. */
export async function preflightBotRevision(
  db: Db,
  scope: Scope,
  config: AgentBehaviorConfigV1,
  preservedReport?: AgentConfigCompatibilityReport,
): Promise<AgentConfigCompatibilityReport> {
  const resolved = new Map<string, string | null>();
  for (const reference of agentBehaviorConfigResourceReferences(config)) {
    const key = resourceKey(reference.kind, reference.resourceId);
    if (!resolved.has(key)) {
      resolved.set(
        key,
        await resolveResourceSpaceId(db, scope, reference.kind, reference.resourceId),
      );
    }
  }
  const resources = await validateAgentBehaviorConfigResources(config, {
    spaceId: scope.spaceId,
    resolveSpaceId: ({ kind, resourceId }) => resolved.get(resourceKey(kind, resourceId)) ?? null,
  });
  const staticReview = reviewAgentBehaviorConfig(config);
  const seen = new Set<string>();
  const issues = [
    ...staticReview.issues,
    ...(preservedReport?.issues ?? []),
    ...resources.issues,
  ].filter((issue) => {
    const key = JSON.stringify([issue.code, issue.path, issue.message, issue.severity]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    status: issues.some((issue) => issue.severity === "blocked")
      ? "blocked"
      : issues.length > 0
        ? "requires_review"
        : "ok",
    issues,
  };
}
