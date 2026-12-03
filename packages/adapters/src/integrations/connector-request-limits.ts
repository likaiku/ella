import type { ConnectorRequestQuota, McpServer, PrismaClient } from "@ella/db";
import { reserveConnectorRequest, runAsSystem } from "@ella/db";
import { z } from "zod";
import { McpHttpRateLimitError } from "../mcp/mcp-http-rate-limit.js";

const positiveInt = z.int().min(1).max(2_147_483_647);
const identifier = z.string().trim().min(1);
const quotaWindow = z.strictObject({ limit: positiveInt, windowSeconds: positiveInt });
const limits = z.strictObject({
  organization: quotaWindow.optional(),
  connection: quotaWindow.optional(),
  maxConcurrentPerConnection: positiveInt.optional(),
  circuitBreaker: z
    .strictObject({ failureThreshold: positiveInt, openSeconds: positiveInt })
    .optional(),
  providerGroups: z
    .array(quotaWindow.extend({ id: identifier, connectionIds: z.array(identifier).min(1) }))
    .default([]),
});

export function connectorRequestLimitsFromEnv(source: NodeJS.ProcessEnv) {
  const raw = source.INTEGRATION_REQUEST_LIMITS?.trim();
  if (!raw) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("INTEGRATION_REQUEST_LIMITS must contain valid JSON");
  }
  const parsed = limits.safeParse(value);
  if (!parsed.success) {
    throw new Error("INTEGRATION_REQUEST_LIMITS must declare positive limits and windowSeconds");
  }

  const groupIds = new Set<string>();
  const groupsByConnection = new Map<string, ConnectorRequestQuota>();
  for (const group of parsed.data.providerGroups) {
    if (groupIds.has(group.id)) {
      throw new Error("INTEGRATION_REQUEST_LIMITS repeats a provider group ID");
    }
    groupIds.add(group.id);
    for (const id of group.connectionIds) {
      if (groupsByConnection.has(id)) {
        throw new Error("INTEGRATION_REQUEST_LIMITS assigns a connection more than once");
      }
      groupsByConnection.set(id, {
        key: JSON.stringify(["provider", group.id]),
        limit: group.limit,
        windowSeconds: group.windowSeconds,
      });
    }
  }
  return {
    organization: parsed.data.organization,
    connection: parsed.data.connection,
    maxConcurrentPerConnection: parsed.data.maxConcurrentPerConnection,
    circuitBreaker: parsed.data.circuitBreaker,
    groupsByConnection,
  };
}

export function createMcpRequestAdmission(
  prisma: PrismaClient,
  settings: NonNullable<ReturnType<typeof connectorRequestLimitsFromEnv>>,
) {
  return async (server: Pick<McpServer, "id" | "spaceId">) => {
    const quotas: ConnectorRequestQuota[] = [];
    if (settings.connection) {
      quotas.push({ key: JSON.stringify(["connection", server.id]), ...settings.connection });
    }
    if (settings.organization) {
      // An available personal connection may run in a Space outside the organization that owns it.
      const { organizationId } = await runAsSystem("resolve MCP quota ownership", () =>
        prisma.space.findFirstOrThrow({
          where: { id: server.spaceId },
          select: { organizationId: true },
        }),
      );
      quotas.push({
        key: JSON.stringify(["organization", organizationId]),
        ...settings.organization,
      });
    }
    const providerGroup = settings.groupsByConnection.get(server.id);
    if (providerGroup) quotas.push(providerGroup);
    if (!quotas.length) return undefined;
    return async (signal: AbortSignal | undefined) => {
      const retryAt = await reserveConnectorRequest(prisma, quotas, signal);
      if (retryAt !== undefined) throw new McpHttpRateLimitError(retryAt, "quota");
    };
  };
}
