import type { McpRuntimeHealth } from "@ella/contracts";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";

export const MCP_SERVER_HEALTH_RESET = {
  healthStatus: "unknown",
  healthMessage: null,
  healthToolCount: null,
  healthCheckedAt: null,
  healthLastSuccessAt: null,
  healthIssue: null,
} as const;

/** Use only with connection IDs from the caller's authorized MCP read. */
export async function readMcpRuntimeHealth(
  prisma: Pick<PrismaClient, "$queryRaw">,
  servers: readonly { id: string }[],
  circuitEnabled = true,
): Promise<Map<string, McpRuntimeHealth>> {
  if (!servers.length) return new Map();

  const states = await prisma.$queryRaw<
    Array<{ id: string; state: McpRuntimeHealth["circuit"] | null; retryAt: Date | null }>
  >`
    SELECT s."id",
      CASE WHEN c."serverId" IS NULL THEN NULL
           WHEN c."openUntil" IS NULL THEN 'closed'
           WHEN recovery."key" IS NOT NULL THEN 'half-open'
           ELSE 'open' END AS "state",
      GREATEST(
        CASE WHEN c."openUntil" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN c."openUntil" END,
        CASE WHEN h."retryUntil" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN h."retryUntil" END,
        recovery."expiresAt" AT TIME ZONE 'UTC'
      ) AS "retryAt"
    FROM "mcp_servers" s
    LEFT JOIN "mcp_server_circuits" c ON ${circuitEnabled}
      AND c."serverId" = s."id" AND c."revision" = s."revision"
    LEFT JOIN "mcp_server_http_cooldowns" h ON h."serverId" = s."id" AND h."revision" = s."revision"
    LEFT JOIN "leases" recovery ON recovery."key" = 'mcp-circuit:' || s."id" || ':' || s."revision"
      AND c."openUntil" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      AND recovery."expiresAt" > CURRENT_TIMESTAMP
    WHERE s."id" IN (${Prisma.join(servers.map(({ id }) => id))})
  `;
  return new Map(
    states.map(({ id, state, retryAt }) => [
      id,
      {
        ...(state ? { circuit: state } : {}),
        ...(retryAt ? { retryAt: retryAt.toISOString() } : {}),
      },
    ]),
  );
}
