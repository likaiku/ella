import type {
  AssignOrganizationIntegrationMcpBotInput,
  ConfigureOrganizationIntegrationMcpServerInput,
  McpRuntimeHealth,
  OrganizationIntegrationMcpAssignment,
  OrganizationIntegrationMcpServer,
  UpdateOrganizationIntegrationMcpServerInput,
} from "@ella/contracts";
import { mcpServerHealthFromRow } from "@ella/contracts";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { MCP_SERVER_HEALTH_RESET, readMcpRuntimeHealth } from "./mcp-server-health.js";
import type { OrganizationIntegrationActor } from "./organization-integrations.js";
import {
  OrganizationIntegrationError,
  requireOrganizationIntegrationManager,
} from "./organization-integrations.js";

type McpSharingDb = Pick<
  PrismaClient,
  | "$queryRaw"
  | "$transaction"
  | "organizationIntegrationResource"
  | "mcpServer"
  | "botMcpServer"
  | "bot"
  | "organization"
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

type McpServerRow = Prisma.McpServerGetPayload<object>;

function toolsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tool): tool is string => typeof tool === "string")
    : [];
}

export function organizationIntegrationMcpAssignmentDto(row: {
  botId: string;
  spaceId: string;
  allowAllTools: boolean;
  allowedTools: unknown;
}): OrganizationIntegrationMcpAssignment {
  return {
    botId: row.botId,
    spaceId: row.spaceId,
    allowAllTools: row.allowAllTools,
    allowedTools: toolsOf(row.allowedTools),
  };
}

export function organizationIntegrationMcpServerDto(
  row: McpServerRow,
  organizationId: string,
  integrationId: string,
  assignments: OrganizationIntegrationMcpAssignment[],
  runtime?: McpRuntimeHealth,
): OrganizationIntegrationMcpServer {
  return {
    id: row.id,
    organizationId,
    integrationId,
    name: row.name,
    description: row.description,
    transport: row.transport === "sse" ? "sse" : "streamable_http",
    endpoint: String(row.endpoint),
    enabled: row.enabled,
    revision: row.revision,
    health: mcpServerHealthFromRow(row, runtime),
    assignments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The slug an organization server is addressed by in tool names. */
export function organizationMcpSlug(integrationId: string): string {
  return `org-${integrationId}`;
}

async function findMcpIntegration(
  db: Pick<Prisma.TransactionClient, "organizationIntegrationResource">,
  organizationId: string,
  integrationId: string,
): Promise<{ id: string; name: string }> {
  const integration = await db.organizationIntegrationResource.findFirst({
    where: { id: integrationId, organizationId },
    select: { id: true, name: true, kind: true },
  });
  if (!integration) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  if (integration.kind !== "mcp")
    throw new OrganizationIntegrationError("BAD_REQUEST", "Only MCP integrations share a server");
  return integration;
}

async function audit(
  tx: Prisma.TransactionClient,
  action: string,
  actor: OrganizationIntegrationActor,
  integration: { id: string; name: string },
  target: { type: string; id: string },
  metadata: Record<string, string | boolean | string[]>,
): Promise<void> {
  await recordAuditEventInTransaction(tx, {
    action,
    actor: { type: "user", id: actor.userId },
    organizationId: actor.organizationId,
    target: { ...target, label: integration.name },
    metadata: { integrationId: integration.id, ...metadata },
  });
}

export async function listOrganizationIntegrationMcpServers(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  circuitEnabled = true,
): Promise<OrganizationIntegrationMcpServer[]> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const rows = await prisma.mcpServer.findMany({
    where: { integration: { organizationId: actor.organizationId } },
    include: { assignments: true },
    orderBy: [{ name: "asc" }],
  });
  const health = await readMcpRuntimeHealth(prisma, rows, circuitEnabled);
  return rows.map((row) =>
    organizationIntegrationMcpServerDto(
      row,
      actor.organizationId,
      String(row.integrationId),
      row.assignments.map((assignment) => organizationIntegrationMcpAssignmentDto(assignment)),
      health.get(row.id),
    ),
  );
}

export async function configureOrganizationIntegrationMcpServer(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  input: ConfigureOrganizationIntegrationMcpServerInput,
): Promise<OrganizationIntegrationMcpServer> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findMcpIntegration(tx, actor.organizationId, input.integrationId);
      const existing = await tx.mcpServer.findFirst({
        where: {
          integrationId: integration.id,
          integration: { organizationId: actor.organizationId },
        },
      });
      if (existing) {
        if (existing.spaceId !== actor.spaceId)
          throw new OrganizationIntegrationError(
            "FORBIDDEN",
            "Configure this server from the space it belongs to",
          );
        const updated = await tx.mcpServer.update({
          where: { id: existing.id },
          data: {
            name: input.name ?? integration.name,
            description: input.description ?? existing.description,
            transport: input.transport,
            endpoint: input.endpoint,
            enabled: input.enabled,
            revision: { increment: 1 },
            ...MCP_SERVER_HEALTH_RESET,
          },
        });
        await audit(
          tx,
          "organization.integration.mcp.configured",
          actor,
          integration,
          { type: "organization_integration_mcp_server", id: updated.id },
          { transport: input.transport },
        );
        return updated;
      }
      const created = await tx.mcpServer.create({
        data: {
          spaceId: actor.spaceId,
          userId: actor.userId,
          integrationId: integration.id,
          slug: organizationMcpSlug(integration.id),
          name: input.name ?? integration.name,
          description: input.description ?? "",
          transport: input.transport,
          endpoint: input.endpoint,
          enabled: input.enabled,
        },
      });
      await audit(
        tx,
        "organization.integration.mcp.configured",
        actor,
        integration,
        { type: "organization_integration_mcp_server", id: created.id },
        { transport: input.transport },
      );
      return created;
    }),
  );
  return organizationIntegrationMcpServerDto(
    row,
    actor.organizationId,
    String(row.integrationId),
    [],
  );
}

export async function updateOrganizationIntegrationMcpServer(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  input: UpdateOrganizationIntegrationMcpServerInput,
): Promise<OrganizationIntegrationMcpServer> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const { row, assignments } = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findMcpIntegration(tx, actor.organizationId, input.integrationId);
      const existing = await tx.mcpServer.findFirst({
        where: {
          integrationId: integration.id,
          integration: { organizationId: actor.organizationId },
        },
      });
      if (!existing) throw new OrganizationIntegrationError("NOT_FOUND", "MCP server not found");
      const updated = await tx.mcpServer.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.endpoint !== undefined
            ? { endpoint: input.endpoint, revision: { increment: 1 } }
            : {}),
          ...(input.endpoint !== undefined && input.endpoint !== existing.endpoint
            ? MCP_SERVER_HEALTH_RESET
            : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        },
        include: { assignments: true },
      });
      await audit(
        tx,
        "organization.integration.mcp.updated",
        actor,
        integration,
        { type: "organization_integration_mcp_server", id: updated.id },
        { enabled: updated.enabled },
      );
      return {
        row: updated,
        assignments: updated.assignments.map((entry) =>
          organizationIntegrationMcpAssignmentDto(entry),
        ),
      };
    }),
  );
  return organizationIntegrationMcpServerDto(
    row,
    actor.organizationId,
    String(row.integrationId),
    assignments,
  );
}

export async function removeOrganizationIntegrationMcpServer(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string },
): Promise<void> {
  await requireOrganizationIntegrationManager(prisma, actor);
  await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findMcpIntegration(tx, actor.organizationId, input.integrationId);
      const existing = await tx.mcpServer.findFirst({
        where: {
          integrationId: integration.id,
          integration: { organizationId: actor.organizationId },
        },
        select: { id: true },
      });
      if (!existing) throw new OrganizationIntegrationError("NOT_FOUND", "MCP server not found");
      await tx.mcpServer.delete({ where: { id: existing.id } });
      await audit(
        tx,
        "organization.integration.mcp.removed",
        actor,
        integration,
        { type: "organization_integration_mcp_server", id: existing.id },
        {},
      );
    }),
  );
}

export async function assignOrganizationIntegrationMcpBot(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  input: AssignOrganizationIntegrationMcpBotInput,
): Promise<OrganizationIntegrationMcpAssignment> {
  await requireOrganizationIntegrationManager(prisma, actor);
  const allowedTools = [...new Set(input.allowedTools.map((tool) => tool.trim()).filter(Boolean))];
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findMcpIntegration(tx, actor.organizationId, input.integrationId);
      const server = await tx.mcpServer.findFirst({
        where: {
          integrationId: integration.id,
          integration: { organizationId: actor.organizationId },
        },
        select: { id: true },
      });
      if (!server) throw new OrganizationIntegrationError("NOT_FOUND", "MCP server not found");
      // The agent and the assignment live in the manager's space; a bot elsewhere is
      // outside what this session may write (E6 owns cross-space administration).
      const bot = await tx.bot.findFirst({
        where: {
          id: input.botId,
          spaceId: actor.spaceId,
          space: { organizationId: actor.organizationId },
        },
        select: { id: true, spaceId: true, userId: true },
      });
      if (!bot) throw new OrganizationIntegrationError("NOT_FOUND", "Agent not found");
      const row = await tx.botMcpServer.upsert({
        where: { botId_serverId: { botId: bot.id, serverId: server.id } },
        create: {
          spaceId: bot.spaceId,
          botId: bot.id,
          serverId: server.id,
          userId: bot.userId,
          allowAllTools: input.allowAllTools,
          allowedTools,
        },
        update: { allowAllTools: input.allowAllTools, allowedTools },
      });
      await audit(
        tx,
        "organization.integration.mcp.assigned",
        actor,
        integration,
        { type: "organization_integration_mcp_assignment", id: row.id },
        {
          botId: bot.id,
          allowAllTools: row.allowAllTools,
          allowedTools: toolsOf(row.allowedTools),
        },
      );
      return organizationIntegrationMcpAssignmentDto(row);
    }),
  );
}

export async function unassignOrganizationIntegrationMcpBot(
  prisma: McpSharingDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string; botId: string },
): Promise<void> {
  await requireOrganizationIntegrationManager(prisma, actor);
  await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const integration = await findMcpIntegration(tx, actor.organizationId, input.integrationId);
      const row = await tx.botMcpServer.findFirst({
        where: {
          botId: input.botId,
          server: {
            integrationId: integration.id,
            integration: { organizationId: actor.organizationId },
          },
        },
        select: { id: true },
      });
      if (!row) throw new OrganizationIntegrationError("NOT_FOUND", "Assignment not found");
      await tx.botMcpServer.delete({ where: { id: row.id } });
      await audit(
        tx,
        "organization.integration.mcp.unassigned",
        actor,
        integration,
        { type: "organization_integration_mcp_assignment", id: row.id },
        { botId: input.botId },
      );
    }),
  );
}
