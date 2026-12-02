import type { OrganizationOverview, OrganizationOverviewMetric } from "@ella/contracts";
import { GUEST_ROLE } from "../billing/billing.js";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { OrganizationAdminRequiredError, organizationRole } from "./organization-members.js";

const ACTIVE_MEMBER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const HEALTH_SOURCE = "messaging_installation_and_organization_mcp_server";

type Db = Pick<
  PrismaClient,
  | "member"
  | "space"
  | "bot"
  | "run"
  | "usageRecord"
  | "workflowExecution"
  | "organizationKnowledgeDocument"
  | "externalMessage"
  | "messagingInstallation"
  | "mcpServer"
>;

function metric(source: string, value: string | number | null): OrganizationOverviewMetric {
  return value === null
    ? { source, availability: "unavailable" }
    : { source, availability: "available", value };
}

type ProbeGroup = { healthStatus: string; _count: { _all: number; healthCheckedAt: number } };

function health(groups: readonly ProbeGroup[]): OrganizationOverviewMetric {
  let fullyHealthy = groups.length > 0;
  for (const { healthStatus, _count } of groups) {
    if (_count.healthCheckedAt > 0 && (healthStatus === "error" || healthStatus === "unhealthy"))
      return metric(HEALTH_SOURCE, "degraded");
    if (
      _count.healthCheckedAt < _count._all ||
      (healthStatus !== "ok" && healthStatus !== "healthy")
    )
      fullyHealthy = false;
  }
  return metric(HEALTH_SOURCE, fullyHealthy ? "healthy" : null);
}

export async function organizationOverview(
  db: Db,
  input: { organizationId: string; userId: string },
): Promise<OrganizationOverview> {
  const { organizationId, userId } = input;
  const membership = await db.member.findFirst({
    where: { organizationId, userId },
    select: { role: true },
  });
  if (!membership) throw new IsolationError();
  if (organizationRole(membership.role) === "member") throw new OrganizationAdminRequiredError();

  return runAsSystem("aggregate a manager's organization across its spaces", () =>
    aggregateOrganization(db, organizationId),
  );
}

async function aggregateOrganization(
  db: Db,
  organizationId: string,
): Promise<OrganizationOverview> {
  const generatedAt = new Date();
  const activeSince = new Date(generatedAt.getTime() - ACTIVE_MEMBER_WINDOW_MS);
  const member = { organizationId, role: { not: GUEST_ROLE } };
  const liveSpace = { organizationId, deletingAt: null };
  const spaces = await db.space.findMany({ where: liveSpace, select: { id: true } });
  const inSpace = { spaceId: { in: spaces.map(({ id }) => id) } };
  const checkCounts = { _all: true, healthCheckedAt: true } as const;
  const [
    members,
    activeMembers,
    agents,
    runs,
    usage,
    workflows,
    documents,
    messages,
    channels,
    servers,
  ] = await Promise.all([
    db.member.count({ where: member }),
    db.member.count({
      where: {
        ...member,
        user: {
          sessions: {
            some: { activeOrganizationId: organizationId, updatedAt: { gte: activeSince } },
          },
        },
      },
    }),
    db.bot.count({ where: inSpace }),
    db.run.groupBy({ by: ["status"], where: inSpace, _count: { _all: true } }),
    db.usageRecord.aggregate({
      where: inSpace,
      _sum: { totalTokens: true, costUsd: true },
      _count: { _all: true, totalTokens: true, costUsd: true },
    }),
    db.workflowExecution.count({ where: inSpace }),
    db.organizationKnowledgeDocument.count({ where: { organizationId, space: liveSpace } }),
    db.externalMessage.count({ where: { externalConversation: { space: liveSpace } } }),
    db.messagingInstallation.groupBy({
      by: ["healthStatus"],
      where: { ...inSpace, status: "active" },
      _count: checkCounts,
    }),
    db.mcpServer.groupBy({
      by: ["healthStatus"],
      where: {
        ...inSpace,
        enabled: true,
        integration: { organizationId, status: { not: "disabled" } },
      },
      _count: checkCounts,
    }),
  ]);
  const count = new Map(runs.map((run) => [run.status, run._count._all]));
  const failed = count.get("failed") ?? 0;
  const finished = failed + (count.get("completed") ?? 0);
  return {
    organizationId,
    generatedAt: generatedAt.toISOString(),
    members: metric("member", members),
    activeMembers: metric("session", activeMembers),
    agents: metric("bot", agents),
    agentRuns: metric(
      "run",
      runs.reduce((total, run) => total + run._count._all, 0),
    ),
    workflowRuns: metric("workflow_execution", workflows),
    knowledgeDocuments: metric("organization_knowledge_document", documents),
    channelMessages: metric("external_message", messages),
    usageTokens: metric(
      "usage_record",
      usage._count.totalTokens === usage._count._all ? usage._sum.totalTokens : null,
    ),
    usageCostUsd: metric(
      "usage_record",
      usage._count.costUsd === usage._count._all ? usage._sum.costUsd : null,
    ),
    runFailureRate: metric("run", finished > 0 ? failed / finished : null),
    health: health([...channels, ...servers]),
  };
}
