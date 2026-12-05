import type {
  AgentBehaviorConfigV1,
  AgentBehaviorResourceKind,
  AgentConfigCompatibilityIssue,
  AgentConfigCompatibilityReport,
  BotRevisionCompatibilityReport,
  BotRevisionPreflightIssue,
  BusinessKnowledgeConfig,
} from "@ella/contracts";
import {
  agentBehaviorConfigResourceReferences,
  businessConnectorGrants,
  businessKnowledgePreflightIssues,
  reviewAgentBehaviorConfig,
  validateAgentBehaviorConfigResources,
} from "@ella/contracts";
import { renderBusinessProfilePrompt } from "@ella/core";
import { publishingAsBusinessAgent } from "@ella/core/node/bot-revision-dependency";
import { readStoredBusinessProfileVersionProfile } from "../business/business-profile-version.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { JsonColumnMismatchError } from "../database/json-column.js";
import { resolveOrganizationIntegrationGrantForSubject } from "../integrations/organization-integration-grants.js";
import { availableInSpace } from "../spaces/availability.js";

type Db = PrismaClient | Prisma.TransactionClient;
type Scope = { spaceId: string; botOwnerUserId: string; botId?: string };

export type BotRevisionPreflightContext = {
  spaceId: string;
  botId: string;
  baseDependencyDigest: string | null;
  publishInput: {
    businessProfileVersionId?: string;
    publishAsBusinessAgent?: boolean;
  };
  businessProfile: { id: string; botId: string; currentVersionId: string | null } | null;
  businessProfileVersion: {
    id: string;
    spaceId: string;
    profileId: string;
    status: string;
    digest: string;
    profile: unknown;
    businessProfileBotId: string;
  } | null;
  businessAgentWorkflows: Array<{
    workflowDefinitionId: string;
    workflowVersionId: string;
    enabled: boolean;
  }>;
  /** Omitted when this caller has not loaded the behavior config. The stored preflight reads it. */
  knowledge?: BusinessKnowledgeConfig;
  connectors?: ReadonlyArray<{ id: string; granted: boolean }>;
  workflowVersions?: Array<{
    id: string;
    spaceId: string;
    workflowDefinitionId: string;
    status: string;
  }>;
};

export function resolveBusinessProfileVersionIdForPublish(
  context: BotRevisionPreflightContext,
): string | null {
  return (
    context.publishInput.businessProfileVersionId ??
    context.businessProfile?.currentVersionId ??
    null
  );
}

function businessProfileIssues(
  context: BotRevisionPreflightContext,
): BotRevisionCompatibilityReport["issues"] {
  if (
    !publishingAsBusinessAgent({
      businessProfile: context.businessProfile,
      publishInput: context.publishInput,
    })
  ) {
    return [];
  }
  const version = context.businessProfileVersion;
  if (!context.businessProfile || !version) {
    return [
      {
        code: "business_profile_missing",
        severity: "blocked",
        message: "Business profile version is missing",
      },
    ];
  }
  const issues: BotRevisionCompatibilityReport["issues"] = [];
  if (version.spaceId !== context.spaceId) {
    issues.push({
      code: "business_profile_cross_space",
      severity: "blocked",
      message: "Business profile version belongs to another space",
    });
  }
  if (version.status !== "PUBLISHED") {
    issues.push({
      code: "business_profile_draft",
      severity: "blocked",
      message: "Business profile version is not published",
    });
  }
  try {
    readStoredBusinessProfileVersionProfile(version.profile, { id: version.id });
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
    issues.push({
      code: "business_profile_invalid",
      severity: "blocked",
      message: "Business profile version is not valid",
    });
  }
  return issues;
}

function businessWorkflowIssues(
  context: BotRevisionPreflightContext,
): BotRevisionCompatibilityReport["issues"] {
  const issues: BotRevisionCompatibilityReport["issues"] = [];
  const versions = context.workflowVersions ?? [];
  for (const workflow of context.businessAgentWorkflows) {
    const version = versions.find(
      (item) =>
        item.id === workflow.workflowVersionId &&
        item.workflowDefinitionId === workflow.workflowDefinitionId,
    );
    if (!version) {
      issues.push({
        code: "business_workflow_missing",
        severity: "blocked",
        message: "Workflow version is missing",
      });
      continue;
    }
    if (version.spaceId !== context.spaceId) {
      issues.push({
        code: "business_workflow_cross_space",
        severity: "blocked",
        message: "Workflow version belongs to another space",
      });
    }
    if (version.status.toLowerCase() !== "published") {
      issues.push({
        code: "business_workflow_unpublished",
        severity: "blocked",
        message: "Workflow version is not published",
      });
    }
  }
  return issues;
}

function businessKnowledgeContextIssues(
  context: BotRevisionPreflightContext,
): BotRevisionPreflightIssue[] {
  if (
    !context.knowledge ||
    !publishingAsBusinessAgent({
      businessProfile: context.businessProfile,
      publishInput: context.publishInput,
    })
  ) {
    return [];
  }
  return businessKnowledgePreflightIssues({
    spaceId: context.spaceId,
    knowledge: context.knowledge,
    connectors: context.connectors ?? [],
    materials: profileMaterials(context),
  });
}

function profileMaterials(context: BotRevisionPreflightContext): unknown[] {
  const version = context.businessProfileVersion;
  if (!version) return [];
  return profileTextMaterials(version.profile, version.id);
}

function profileTextMaterials(profile: unknown, id: string): unknown[] {
  const materials = [profile];
  try {
    const parsed = readStoredBusinessProfileVersionProfile(profile, { id });
    materials.push(renderBusinessProfilePrompt(parsed));
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
  }
  return materials;
}

function preflightBusinessAgentRevision(
  context: BotRevisionPreflightContext,
): BotRevisionCompatibilityReport {
  const issues = [
    ...businessProfileIssues(context),
    ...businessWorkflowIssues(context),
    ...businessKnowledgeContextIssues(context),
  ];
  return { issues, blocked: issues.some((issue) => issue.severity === "blocked") };
}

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
    case "approvalProfile": {
      const policy = await db.businessApprovalPolicy.findFirst({
        where: { id: resourceId, spaceId: scope.spaceId },
        select: { id: true },
      });
      return policy ? scope.spaceId : null;
    }
    case "memoryPolicy":
    case "ragConfig":
    case "voice":
    case "networkProfile":
      return null;
  }
}

/** Resolves every reference against current database state; no provider or network calls. */
export function preflightBotRevision(
  context: BotRevisionPreflightContext,
): BotRevisionCompatibilityReport;
export function preflightBotRevision(
  db: Db,
  scope: Scope,
  config: AgentBehaviorConfigV1,
  preservedReport?: AgentConfigCompatibilityReport,
): Promise<AgentConfigCompatibilityReport>;
export function preflightBotRevision(
  dbOrContext: Db | BotRevisionPreflightContext,
  scope?: Scope,
  config?: AgentBehaviorConfigV1,
  preservedReport?: AgentConfigCompatibilityReport,
): BotRevisionCompatibilityReport | Promise<AgentConfigCompatibilityReport> {
  if (scope === undefined || config === undefined) {
    return preflightBusinessAgentRevision(dbOrContext as BotRevisionPreflightContext);
  }
  return preflightStoredBotRevision(dbOrContext as Db, scope, config, preservedReport);
}

async function preflightStoredBotRevision(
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
  const knowledgeIssues = scope.botId
    ? await businessAgentKnowledgeIssues(db, { ...scope, botId: scope.botId }, config)
    : [];
  const staticReview = reviewAgentBehaviorConfig(config);
  const seen = new Set<string>();
  const issues = [
    ...staticReview.issues,
    ...(preservedReport?.issues ?? []),
    ...resources.issues,
    ...knowledgeIssues,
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

async function businessAgentKnowledgeIssues(
  db: Db,
  scope: Scope & { botId: string },
  config: AgentBehaviorConfigV1,
): Promise<AgentConfigCompatibilityIssue[]> {
  const profile = await db.businessProfile.findFirst({
    where: { botId: scope.botId, spaceId: scope.spaceId },
    select: { id: true },
  });
  if (!profile) return [];
  const [connectors, materials] = await Promise.all([
    readBusinessAgentConnectors(db, scope, config),
    readBusinessAgentMaterials(db, scope, profile.id, config),
  ]);
  return businessKnowledgePreflightIssues({
    spaceId: scope.spaceId,
    knowledge: config.knowledge,
    connectors,
    materials,
  }).map(toAgentKnowledgeIssue);
}

async function readBusinessAgentConnectors(
  db: Db,
  scope: Scope & { botId: string },
  config: AgentBehaviorConfigV1,
) {
  const referencedIds = config.capabilities.mcpServers.map((server) => server.serverId);
  if (referencedIds.length === 0) return [];
  const available = await db.mcpServer.findMany({
    where: {
      id: { in: referencedIds },
      enabled: true,
      ...availableInSpace({ spaceId: scope.spaceId, userId: scope.botOwnerUserId }),
    },
    select: { id: true, integrationId: true },
  });
  const integrationAllowed = new Map<string, boolean>();
  const integrationIds = [
    ...new Set(available.flatMap((row) => (row.integrationId ? [row.integrationId] : []))),
  ];
  if (integrationIds.length > 0) {
    const space = await db.space.findUnique({
      where: { id: scope.spaceId },
      select: { organizationId: true },
    });
    if (space) {
      for (const integrationId of integrationIds) {
        // The publish transaction is already open. This read does not start another one.
        const decision = await resolveOrganizationIntegrationGrantForSubject(
          db as Parameters<typeof resolveOrganizationIntegrationGrantForSubject>[0],
          {
            organizationId: space.organizationId,
            integrationId,
            userId: scope.botOwnerUserId,
            spaceId: scope.spaceId,
            agentId: scope.botId,
          },
        );
        integrationAllowed.set(integrationId, decision.allowed);
      }
    }
  }
  return businessConnectorGrants({ referencedIds, available, integrationAllowed });
}

async function readBusinessAgentMaterials(
  db: Db,
  scope: Scope,
  profileId: string,
  config: AgentBehaviorConfigV1,
): Promise<unknown[]> {
  const materials: unknown[] = [config];
  const version = await db.businessProfileVersion.findFirst({
    where: { profileId, spaceId: scope.spaceId },
    orderBy: { versionNumber: "desc" },
    select: { id: true, profile: true },
  });
  if (!version) return materials;
  materials.push(...profileTextMaterials(version.profile, version.id));
  return materials;
}

function toAgentKnowledgeIssue(issue: BotRevisionPreflightIssue): AgentConfigCompatibilityIssue {
  return {
    code: issue.code,
    path:
      issue.code === "business_connector_unauthorized"
        ? ["capabilities", "mcpServers"]
        : ["knowledge"],
    message: issue.message,
    severity: issue.severity === "blocked" ? "blocked" : "review",
  };
}
