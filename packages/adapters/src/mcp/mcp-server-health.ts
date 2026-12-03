import type { McpRuntimeHealth, McpServerHealth, McpServerHealthIssue } from "@ella/contracts";
import { MCP_OAUTH_CLIENT_REQUIRED, mcpServerHealthFromRow } from "@ella/contracts";
import type { McpServer, PrismaClient, ThreadEvents } from "@ella/db";
import { bestEffort, getLogger } from "@ella/logging";

const HEALTH_MESSAGE_MAX = 2000;

/** What the MCP SDK throws when an authorization server offers no dynamic client
 * registration; only a client registered with it out of band can sign in. */
export const MCP_DYNAMIC_REGISTRATION_UNSUPPORTED =
  "Incompatible auth server: does not support dynamic client registration";

/** Whether connecting failed because the server needs a pre-registered OAuth client. */
export function needsMcpOAuthClient(error: unknown, depth = 0): boolean {
  if (depth > 5 || !(error instanceof Error)) return false;
  if (error.message.includes(MCP_DYNAMIC_REGISTRATION_UNSUPPORTED)) return true;
  return needsMcpOAuthClient(error.cause, depth + 1);
}

/** A health observation to persist on an MCP server row. `checkedAt` defaults to now. */
export type McpServerHealthUpdate = {
  status: McpServerHealth["status"];
  message?: string | null;
  issue?: McpServerHealthIssue;
  toolCount?: number | null;
};

export const personalMcpHealthScope = (userId: string) => `mcp-health:${userId}`;

export async function publishPersonalMcpHealth(
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  server: Pick<McpServer, "integrationId" | "userId">,
): Promise<void> {
  if (server.integrationId === null)
    await events?.publishSpaceChange?.(personalMcpHealthScope(server.userId), "mcpHealth");
}

/**
 * Persist the last launch/discovery outcome of an MCP server so the settings UI can show it.
 * Never throws: a health write must not turn a working tool call into a failure.
 */
export async function recordMcpServerHealth(
  prisma: PrismaClient,
  serverId: string,
  update: McpServerHealthUpdate,
  /** Only record it while the server still has this revision, so a result about old
   * settings never replaces one about the current settings. */
  revision?: number,
  events?: Pick<ThreadEvents, "publishSpaceChange">,
): Promise<void> {
  try {
    // updateMany so a server deleted mid-probe is a silent no-op. Only health columns are
    // written: `revision` stays put (a bump evicts live sessions). `updatedAt` is touched by
    // Prisma's @updatedAt, but nothing orders or version-checks on it (it is display-only).
    const checkedAt = new Date();
    const where = { id: serverId, ...(revision === undefined ? {} : { revision }) };
    const data = {
      healthStatus: update.status,
      healthIssue: update.status === "error" ? (update.issue ?? null) : null,
      healthMessage:
        update.status === "ok" || !update.message
          ? null
          : update.message.slice(0, HEALTH_MESSAGE_MAX),
      healthToolCount: update.toolCount ?? null,
      healthCheckedAt: checkedAt,
      ...(update.status === "ok" ? { healthLastSuccessAt: checkedAt } : {}),
    };
    if (!events?.publishSpaceChange) {
      await prisma.mcpServer.updateMany({ where, data });
      return;
    }
    const [server] = await prisma.mcpServer.updateManyAndReturn({
      where,
      data,
      select: { integrationId: true, userId: true },
    });
    if (server)
      await bestEffort("publish MCP server health", publishPersonalMcpHealth(events, server));
  } catch (error) {
    getLogger().error("mcp server health write failed", error, { "mcp.server.id": serverId });
  }
}

export function mcpServerHealthDto(
  row: Parameters<typeof mcpServerHealthFromRow>[0],
  runtime?: McpRuntimeHealth,
): McpServerHealth {
  const health = mcpServerHealthFromRow(row, runtime);
  return {
    ...health,
    code:
      health.status === "error" && health.message?.includes(MCP_DYNAMIC_REGISTRATION_UNSUPPORTED)
        ? MCP_OAUTH_CLIENT_REQUIRED
        : null,
  };
}
