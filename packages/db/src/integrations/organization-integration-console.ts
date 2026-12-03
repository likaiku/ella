import type {
  AuditEventPage,
  ConnectionHealthStatus,
  OrganizationIntegrationAuditInput,
  OrganizationIntegrationCredentialStatus,
  OrganizationIntegrationDetail,
  OrganizationIntegrationHealth,
  OrganizationIntegrationOverview,
  OrganizationIntegrationUsage,
  OrganizationIntegrationWindow,
  OrganizationIntegrationWindowInput,
} from "@ella/contracts";
import { mcpServerHealthFromRow } from "@ella/contracts";
import {
  effectiveOrganizationIntegrationCredentialStatus,
  organizationIntegrationExecutionSupported,
  organizationIntegrationIdForTool,
  organizationIntegrationToolPrefix,
} from "@ella/core";
import { auditEventDto, recordAuditEventInTransaction } from "../account/audit-events.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { JsonObject, readJsonColumn } from "../database/json-column.js";
import { runAsSystem } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { readMcpRuntimeHealth } from "./mcp-server-health.js";
import { organizationIntegrationCredentialDto } from "./organization-integration-credentials.js";
import { organizationIntegrationGrantDto } from "./organization-integration-grants.js";
import {
  organizationIntegrationMcpAssignmentDto,
  organizationIntegrationMcpServerDto,
} from "./organization-integration-mcp-servers.js";
import type { OrganizationIntegrationActor } from "./organization-integrations.js";
import {
  OrganizationIntegrationError,
  organizationIntegrationResourceDto,
  requireOrganizationIntegrationManager,
} from "./organization-integrations.js";

type ConsoleDb = Pick<
  PrismaClient,
  | "$queryRaw"
  | "organization"
  | "organizationIntegrationResource"
  | "organizationIntegrationCredential"
  | "organizationIntegrationGrant"
  | "mcpServer"
  | "botMcpServer"
  | "bot"
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
  | "auditEvent"
>;

type ResourceRow = Prisma.OrganizationIntegrationResourceGetPayload<object>;

/** Tool lifecycle actions the console counts. `tool.call` is the contract this predates. */
const TOOL_ACTIONS = ["tool.call", "tool.completed", "tool.failed", "tool.denied"] as const;

/** How many events one console read aggregates; beyond it the window reports itself sampled. */
const WINDOW_EVENT_LIMIT = 5_000;

const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1_000;

interface ToolWindowEvent {
  action: string;
  outcome: string;
  tool: string;
  label: string | null;
  botId: string | null;
  integrationId: string | undefined;
  reason: string | null;
  durationMs: number | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Audit metadata is written by many callers, so each field the console reads is checked. */
function metadataOf(row: { id: string; metadata: unknown }): Record<string, unknown> {
  return readJsonColumn(
    JsonObject,
    row.metadata,
    { table: "audit_events", column: "metadata", id: row.id },
    { fallback: {} },
  );
}

function windowEvent(row: {
  id: string;
  action: string;
  outcome: string;
  targetId: string | null;
  targetLabel: string | null;
  metadata: unknown;
}): ToolWindowEvent {
  const metadata = metadataOf(row);
  const tool = row.targetId ?? "";
  return {
    action: row.action,
    outcome: row.outcome,
    tool,
    label: row.targetLabel,
    botId: text(metadata.botId),
    // A personal MCP tool and a builtin are not an organization integration's call.
    integrationId: organizationIntegrationIdForTool(tool) ?? undefined,
    reason: text(metadata.reason),
    durationMs: numberOrNull(metadata.durationMs),
  };
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index] ?? null;
}

/**
 * The organization's tool calls in a window, from the audit log it already writes. Attribution
 * comes from the tool name an organization MCP server gives its tools; a call under any other
 * name is counted as unattributed rather than guessed.
 */
async function readToolWindow(
  db: Pick<PrismaClient, "auditEvent">,
  organizationId: string,
  hours: number,
): Promise<{ events: ToolWindowEvent[]; window: OrganizationIntegrationWindow }> {
  const rows = await runAsSystem("read organization integration usage from the audit log", () =>
    db.auditEvent.findMany({
      where: {
        organizationId,
        scope: "organization",
        action: { in: [...TOOL_ACTIONS] },
        createdAt: { gte: new Date(Date.now() - hours * 3_600_000) },
      },
      select: {
        id: true,
        action: true,
        outcome: true,
        targetId: true,
        targetLabel: true,
        metadata: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: WINDOW_EVENT_LIMIT + 1,
    }),
  );
  const sampled = rows.length > WINDOW_EVENT_LIMIT;
  const events = rows.slice(0, WINDOW_EVENT_LIMIT).map(windowEvent);
  const calls = events.filter((event) => event.action !== "tool.denied");
  const failed = calls.filter(
    (event) => event.action === "tool.failed" || event.outcome === "failure",
  );
  const durations = calls
    .map((event) => event.durationMs)
    .filter((value): value is number => value !== null);
  return {
    events,
    window: {
      hours,
      calls: calls.length,
      succeeded: calls.length - failed.length,
      failed: failed.length,
      denied: events.length - calls.length,
      p50Ms: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
      sampled,
    },
  };
}

async function findResource(
  db: Pick<PrismaClient, "organizationIntegrationResource">,
  organizationId: string,
  id: string,
): Promise<ResourceRow> {
  const row = await db.organizationIntegrationResource.findFirst({ where: { id, organizationId } });
  if (!row) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  return row;
}

function credentialDtos(
  rows: Prisma.OrganizationIntegrationCredentialGetPayload<object>[],
  now = new Date(),
) {
  return rows.map((row) => organizationIntegrationCredentialDto(row, now));
}

export async function getOrganizationIntegrationDetail(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; id: string },
  circuitEnabled = true,
): Promise<OrganizationIntegrationDetail> {
  await requireOrganizationIntegrationManager(db, actor);
  const row = await findResource(db, actor.organizationId, input.id);
  const [credentials, grants, server, members, lastUsed] = await Promise.all([
    db.organizationIntegrationCredential.findMany({
      where: { organizationId: actor.organizationId, integrationId: row.id },
      orderBy: [{ credentialType: "asc" }, { id: "asc" }],
    }),
    db.organizationIntegrationGrant.findMany({
      where: { organizationId: actor.organizationId, integrationId: row.id },
      orderBy: [{ principalType: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
    db.mcpServer.findFirst({
      where: { integrationId: row.id, integration: { organizationId: actor.organizationId } },
      include: { assignments: true },
    }),
    db.member.findMany({
      where: {
        organizationId: actor.organizationId,
        userId: { in: [row.createdBy, row.updatedBy] },
      },
      select: { userId: true, user: { select: { name: true } } },
    }),
    runAsSystem("read the last organization integration call from the audit log", () =>
      db.auditEvent.findFirst({
        where: {
          organizationId: actor.organizationId,
          scope: "organization",
          targetId: { startsWith: organizationIntegrationToolPrefix(row.id) },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { createdAt: true },
      }),
    ),
  ]);
  const names = new Map(members.map((member) => [member.userId, member.user.name]));
  const health = await readMcpRuntimeHealth(db, server ? [server] : [], circuitEnabled);
  return {
    integration: organizationIntegrationResourceDto(row),
    createdByName: names.get(row.createdBy) ?? null,
    updatedByName: names.get(row.updatedBy) ?? null,
    credentials: credentialDtos(credentials),
    grants: grants.map(organizationIntegrationGrantDto),
    mcpServer: server
      ? organizationIntegrationMcpServerDto(
          server,
          actor.organizationId,
          String(server.integrationId),
          server.assignments.map(organizationIntegrationMcpAssignmentDto),
          health.get(server.id),
        )
      : null,
    toolCount: server?.healthToolCount ?? null,
    lastUsedAt: lastUsed?.createdAt.toISOString() ?? null,
  };
}

function connectionHealthCondition(
  integration: ResourceRow,
  server: { enabled: boolean } | undefined,
  credentials: OrganizationIntegrationHealth["credentials"],
  observed: ConnectionHealthStatus | undefined,
): ConnectionHealthStatus {
  if (integration.status === "disabled" || server?.enabled === false) return "unavailable";
  if (integration.kind === "mcp" && !credentials.some(({ status }) => status === "active")) {
    if (credentials.length && credentials.every(({ status }) => status === "revoked"))
      return "revoked";
    if (integration.status === "connected") return "auth_required";
  }
  if (integration.status === "error") return "degraded";
  return observed ?? "unknown";
}

async function healthOf(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  rows: ResourceRow[],
  hours: number,
  circuitEnabled = true,
): Promise<OrganizationIntegrationHealth[]> {
  const [credentials, servers, toolWindow] = await Promise.all([
    db.organizationIntegrationCredential.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: [{ credentialType: "asc" }, { id: "asc" }],
    }),
    db.mcpServer.findMany({ where: { integration: { organizationId: actor.organizationId } } }),
    readToolWindow(db, actor.organizationId, hours),
  ]);
  const health = await readMcpRuntimeHealth(db, servers, circuitEnabled);
  const now = new Date();
  return rows.map((row) => {
    const server = servers.find((candidate) => candidate.integrationId === row.id);
    const mcpHealth = server ? mcpServerHealthFromRow(server, health.get(server.id)) : null;
    const connectionCredentials = credentialDtos(
      credentials.filter((credential) => credential.integrationId === row.id),
      now,
    ).map(({ credentialType, status, version, expiresAt }) => ({
      credentialType,
      status,
      version,
      expiresAt,
    }));
    const events = toolWindow.events.filter((event) => event.integrationId === row.id);
    const calls = events.filter((event) => event.action !== "tool.denied");
    const failed = calls.filter(
      (event) => event.action === "tool.failed" || event.outcome === "failure",
    );
    return {
      integrationId: row.id,
      name: row.name,
      kind: row.kind as OrganizationIntegrationHealth["kind"],
      status: row.status as OrganizationIntegrationHealth["status"],
      condition: connectionHealthCondition(
        row,
        server,
        connectionCredentials,
        mcpHealth?.condition,
      ),
      credentials: connectionCredentials,
      mcpHealth,
      lastProbeAt: server?.healthCheckedAt?.toISOString() ?? null,
      toolCount: server?.healthToolCount ?? null,
      window: {
        hours,
        calls: calls.length,
        succeeded: calls.length - failed.length,
        failed: failed.length,
        denied: events.length - calls.length,
        p50Ms: percentile(
          calls.map((event) => event.durationMs).filter((value): value is number => value !== null),
          0.5,
        ),
        p95Ms: percentile(
          calls.map((event) => event.durationMs).filter((value): value is number => value !== null),
          0.95,
        ),
        sampled: toolWindow.window.sampled,
      },
    };
  });
}

export async function listOrganizationIntegrationHealth(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationWindowInput,
  circuitEnabled = true,
): Promise<OrganizationIntegrationHealth[]> {
  await requireOrganizationIntegrationManager(db, actor);
  const rows = await db.organizationIntegrationResource.findMany({
    where: { organizationId: actor.organizationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return healthOf(db, actor, rows, input.hours, circuitEnabled);
}

export async function getOrganizationIntegrationHealth(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; integrationId: string; hours: number },
  circuitEnabled = true,
): Promise<OrganizationIntegrationHealth> {
  await requireOrganizationIntegrationManager(db, actor);
  const row = await findResource(db, actor.organizationId, input.integrationId);
  const [health] = await healthOf(db, actor, [row], input.hours, circuitEnabled);
  if (!health) throw new OrganizationIntegrationError("NOT_FOUND", "Integration not found");
  return health;
}

export async function organizationIntegrationOverview(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationWindowInput,
): Promise<OrganizationIntegrationOverview> {
  await requireOrganizationIntegrationManager(db, actor);
  const organizationId = actor.organizationId;
  const soon = new Date(Date.now() + EXPIRING_SOON_MS);
  const [rows, grants, assignments, credentials, servers, rotations, toolWindow] =
    await Promise.all([
      db.organizationIntegrationResource.findMany({
        where: { organizationId },
        select: { id: true, status: true },
      }),
      db.organizationIntegrationGrant.count({ where: { organizationId } }),
      db.botMcpServer.findMany({
        where: { server: { integrationId: { not: null }, integration: { organizationId } } },
        select: { botId: true },
      }),
      db.organizationIntegrationCredential.findMany({
        where: { organizationId },
        select: { status: true, expiresAt: true },
      }),
      db.mcpServer.findMany({
        where: { integration: { organizationId } },
        select: { healthStatus: true, integrationId: true },
      }),
      db.organizationIntegrationCredential.findMany({
        where: { organizationId, rotatedAt: { not: null } },
        orderBy: [{ rotatedAt: "desc" }, { id: "desc" }],
        take: 5,
        select: {
          id: true,
          integrationId: true,
          version: true,
          rotatedAt: true,
          integration: { select: { name: true } },
        },
      }),
      readToolWindow(db, organizationId, input.hours),
    ]);
  const statuses = rows.map((row) => row.status);
  const count = (status: string) => statuses.filter((candidate) => candidate === status).length;
  const failing = new Set(
    servers
      .filter((server) => server.healthStatus === "error" && server.integrationId !== null)
      .map((server) => String(server.integrationId)),
  );
  for (const row of rows) if (row.status === "error") failing.add(row.id);
  const expiring = credentials.filter((credential) => {
    if (credential.status !== "active" || !credential.expiresAt) return false;
    const expiresAt = credential.expiresAt.getTime();
    return expiresAt > Date.now() && expiresAt <= soon.getTime();
  });
  return {
    counts: {
      installed: rows.length,
      connected: count("connected"),
      pending: count("pending"),
      disabled: count("disabled"),
      error: count("error"),
      agents: new Set(assignments.map((assignment) => assignment.botId)).size,
      grants,
    },
    window: toolWindow.window,
    attention: {
      expiringCredentials: expiring.length,
      failingIntegrations: failing.size,
    },
    recentRotations: rotations.flatMap((row) =>
      row.rotatedAt
        ? [
            {
              integrationId: row.integrationId,
              integrationName: row.integration.name,
              credentialId: row.id,
              version: row.version,
              at: row.rotatedAt.toISOString(),
            },
          ]
        : [],
    ),
  };
}

export async function organizationIntegrationUsage(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationWindowInput,
): Promise<OrganizationIntegrationUsage> {
  await requireOrganizationIntegrationManager(db, actor);
  const [{ events, window }, rows] = await Promise.all([
    readToolWindow(db, actor.organizationId, input.hours),
    db.organizationIntegrationResource.findMany({
      where: { organizationId: actor.organizationId },
      select: { id: true, name: true },
    }),
  ]);
  const names = new Map(rows.map((row) => [row.id, row.name]));
  const integrations = new Map<string, { calls: number; failed: number; denied: number }>();
  const tools = new Map<
    string,
    { label: string | null; calls: number; failed: number; denied: number }
  >();
  const agents = new Map<string, number>();
  const reasons = new Map<string, number>();
  let unattributed = 0;
  for (const event of events) {
    const denied = event.action === "tool.denied";
    const failed = !denied && (event.action === "tool.failed" || event.outcome === "failure");
    if (!event.integrationId) {
      if (!denied) unattributed += 1;
      continue;
    }
    const integration = integrations.get(event.integrationId) ?? {
      calls: 0,
      failed: 0,
      denied: 0,
    };
    const tool = tools.get(event.tool) ?? {
      label: event.label,
      calls: 0,
      failed: 0,
      denied: 0,
    };
    if (denied) {
      integration.denied += 1;
      tool.denied += 1;
    } else {
      integration.calls += 1;
      tool.calls += 1;
      if (failed) {
        integration.failed += 1;
        tool.failed += 1;
      }
      if (event.botId) agents.set(event.botId, (agents.get(event.botId) ?? 0) + 1);
      if (failed && event.reason) reasons.set(event.reason, (reasons.get(event.reason) ?? 0) + 1);
    }
    integrations.set(event.integrationId, integration);
    tools.set(event.tool, tool);
  }
  const botIds = [...agents.keys()];
  const bots = botIds.length
    ? await db.bot.findMany({ where: { id: { in: botIds } }, select: { id: true, name: true } })
    : [];
  const botNames = new Map(bots.map((bot) => [bot.id, bot.name]));
  return {
    hours: input.hours,
    sampled: window.sampled,
    totals: {
      calls: window.calls,
      succeeded: window.succeeded,
      failed: window.failed,
      denied: window.denied,
      unattributed,
    },
    byIntegration: [...integrations.entries()]
      .map(([integrationId, entry]) => ({
        integrationId,
        name: names.get(integrationId) ?? null,
        ...entry,
      }))
      .sort((left, right) => right.calls - left.calls),
    byTool: [...tools.entries()]
      .map(([tool, entry]) => ({ tool, ...entry }))
      .sort((left, right) => right.calls - left.calls)
      .slice(0, 20),
    byAgent: [...agents.entries()]
      .map(([botId, calls]) => ({ botId, label: botNames.get(botId) ?? null, calls }))
      .sort((left, right) => right.calls - left.calls)
      .slice(0, 20),
    errorCodes: [...reasons.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((left, right) => right.count - left.count),
  };
}

/**
 * The integration's slice of the organization's audit log: its own events, its credentials',
 * its server's and its tools' calls. Those objects are addressed by their own ids, so the slice
 * is the union of three lookups in one ordered page.
 */
export async function organizationIntegrationAudit(
  db: ConsoleDb,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationAuditInput,
): Promise<AuditEventPage> {
  await requireOrganizationIntegrationManager(db, actor);
  const integration = await findResource(db, actor.organizationId, input.integrationId);
  const scope: Prisma.AuditEventWhereInput = {
    organizationId: actor.organizationId,
    scope: "organization",
    OR: [
      { targetId: integration.id },
      { targetId: { startsWith: organizationIntegrationToolPrefix(integration.id) } },
      { metadata: { path: ["integrationId"], equals: integration.id } },
    ],
  };
  const rows = await runAsSystem("read one organization integration's audit log", async () => {
    const after = input.cursor
      ? await db.auditEvent.findFirst({
          where: { ...scope, id: input.cursor },
          select: { id: true, createdAt: true },
        })
      : null;
    if (input.cursor && !after) return [];
    return db.auditEvent.findMany({
      where: {
        AND: [
          scope,
          ...(after
            ? [
                {
                  OR: [
                    { createdAt: { lt: after.createdAt } },
                    { createdAt: after.createdAt, id: { lt: after.id } },
                  ],
                },
              ]
            : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  });
  const page = rows.slice(0, input.limit);
  return {
    events: page.map(auditEventDto),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Makes an integration usable by agents, but only once something can actually run: an enabled
 * shared MCP server and an active credential. Publishing is separate from connecting, so a
 * credential is never enough on its own to hand tools to an agent.
 */
export async function publishOrganizationIntegration(
  prisma: PrismaClient,
  actor: OrganizationIntegrationActor,
  input: { organizationId: string; id: string },
) {
  await requireOrganizationIntegrationManager(prisma, actor);
  const row = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const current = await findResource(tx, actor.organizationId, input.id);
      if (!organizationIntegrationExecutionSupported(current.kind))
        throw new OrganizationIntegrationError(
          "BAD_REQUEST",
          "Only MCP integrations can be published today",
        );
      if (current.status === "connected")
        throw new OrganizationIntegrationError("CONFLICT", "The integration is already published");
      if (current.status === "disabled")
        throw new OrganizationIntegrationError(
          "CONFLICT",
          "Enable the integration before publishing it",
        );
      const server = await tx.mcpServer.findFirst({
        where: {
          integrationId: current.id,
          integration: { organizationId: actor.organizationId },
        },
        select: { enabled: true },
      });
      if (!server?.enabled)
        throw new OrganizationIntegrationError(
          "CONFLICT",
          "Configure and enable the shared MCP server first",
        );
      const credentials = await tx.organizationIntegrationCredential.findMany({
        where: { integrationId: current.id },
        select: { status: true, expiresAt: true, ciphertext: true },
      });
      const active = credentials.some(
        (credential) =>
          credential.ciphertext !== null &&
          effectiveOrganizationIntegrationCredentialStatus(
            credential.status as OrganizationIntegrationCredentialStatus,
            credential.expiresAt,
          ) === "active",
      );
      if (!active)
        throw new OrganizationIntegrationError(
          "CONFLICT",
          "Add an active credential before publishing",
        );
      const published = await tx.organizationIntegrationResource.update({
        where: { id: current.id },
        data: { status: "connected", updatedBy: actor.userId },
      });
      await recordAuditEventInTransaction(tx, {
        action: "organization.integration.published",
        actor: { type: "user", id: actor.userId },
        organizationId: actor.organizationId,
        target: { type: "organization_integration", id: published.id, label: published.name },
        metadata: { kind: published.kind, configRevision: published.configRevision },
      });
      return published;
    }),
  );
  return organizationIntegrationResourceDto(row);
}
