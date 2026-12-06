import { CONNECTOR_ERROR_CODES } from "@ella/adapter-kit";
import type { Connection, ConnectionHealthResult } from "@ella/contracts";
import {
  ConnectionHealthStatusSchema,
  connectionLifecycle,
  integrationHealthForLifecycle,
} from "@ella/contracts";
import { IsolationError } from "@ella/db";

/** A personal connection row as the console reads it. Status stays the stored value. */
export interface PersonalConnectionRow {
  id: string;
  connectorId: string;
  provider: string;
  displayName: string;
  status: string;
  allowedTools: string[];
  createdAt: Date;
}

function personalConnectionDto(row: PersonalConnectionRow): Connection | null {
  const lifecycle = connectionLifecycle("connection", row.status);
  // `disabled` is an organization status. A personal row never takes it, and an unknown
  // status is not a connection the console can show.
  if (
    lifecycle !== "pending" &&
    lifecycle !== "connected" &&
    lifecycle !== "revoked" &&
    lifecycle !== "error"
  )
    return null;
  return {
    id: row.id,
    connectorId: row.connectorId,
    provider: row.provider,
    displayName: row.displayName,
    status: lifecycle,
    health: integrationHealthForLifecycle(lifecycle),
    capabilities: [],
    allowedTools: row.allowedTools,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Listed personal accounts. A status this lifecycle does not name is left out. */
export function personalConnectionList(rows: readonly PersonalConnectionRow[]): Connection[] {
  const connections: Connection[] = [];
  for (const row of rows) {
    const connection = personalConnectionDto(row);
    if (connection) connections.push(connection);
  }
  return connections;
}

/** One personal account after a console read or write. An unmapped status is not that account. */
export function personalConnectionRead(row: PersonalConnectionRow): Connection {
  const connection = personalConnectionDto(row);
  if (!connection) throw new IsolationError();
  return connection;
}

export interface ConnectionHealthRow {
  id: string;
  status: string;
  healthStatus: string;
  healthMessage: string | null;
  healthCheckedAt: Date | null;
  healthLastSuccessAt: Date | null;
  healthRevision: number;
}

function isoTime(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

const healthReasons: ReadonlySet<string> = new Set([
  ...CONNECTOR_ERROR_CODES,
  "ACCOUNT_DEAD",
  "ACCOUNT_NOT_FOUND",
  "ACCOUNT_PENDING",
  "ACCOUNT_REFERENCE_MISSING",
  "CANCELLED",
  "CONNECTION_CHANGED",
  "CONNECTION_ERROR",
  "DEGRADED",
  "NOT_CONNECTED",
  "REVOKED",
  "UNSUPPORTED",
]);

function safeReason(value: string | null | undefined): string | null {
  return value && healthReasons.has(value) ? value : "UNKNOWN";
}

const failureHealth: Readonly<Record<string, ConnectionHealthResult["status"]>> = {
  AUTH_EXPIRED: "auth_required",
  AUTH_REVOKED: "revoked",
  PERMISSION_DENIED: "auth_required",
  RATE_LIMITED: "rate_limited",
  UPSTREAM_UNAVAILABLE: "unavailable",
  TIMEOUT: "unavailable",
  ACCOUNT_DEAD: "unavailable",
  UNKNOWN_OUTCOME: "degraded",
  REVOKED: "revoked",
};

export function connectionProbeFailure(error: unknown): {
  status: ConnectionHealthResult["status"];
  reason: string;
} {
  const candidate =
    typeof error === "object" && error !== null && "failure" in error
      ? (error as { failure?: { code?: unknown } }).failure?.code
      : undefined;
  const reason = (typeof candidate === "string" && safeReason(candidate)) || "UNKNOWN";
  return { status: failureHealth[reason] ?? "degraded", reason };
}

export function connectionProbeResult(
  result: { status: "healthy" | "unhealthy" | "unknown"; reason?: string },
  checkedAt: Date,
): { status: ConnectionHealthResult["status"]; reason: string | null; checkedAt: Date } {
  if (result.status === "healthy") return { status: "healthy", reason: null, checkedAt };
  if (result.status === "unknown") {
    return {
      status: "unknown",
      reason: (result.reason && safeReason(result.reason)) || null,
      checkedAt,
    };
  }
  const reason = (result.reason && safeReason(result.reason)) || "DEGRADED";
  return { status: failureHealth[reason] ?? "degraded", reason, checkedAt };
}

export function connectionHealthDto(row: ConnectionHealthRow): ConnectionHealthResult {
  if (row.status === "revoked" || row.status === "disabled") {
    return {
      connectionId: row.id,
      status: row.status === "revoked" ? "revoked" : "unavailable",
      reason: row.status === "revoked" ? "revoked" : "NOT_CONNECTED",
      checkedAt: isoTime(row.healthCheckedAt),
      lastSuccessAt: isoTime(row.healthLastSuccessAt),
    };
  }
  if (row.status !== "connected") {
    return {
      connectionId: row.id,
      status: row.status === "error" ? "degraded" : "unknown",
      reason: row.status === "error" ? "CONNECTION_ERROR" : "NOT_CONNECTED",
      checkedAt: null,
      lastSuccessAt: null,
    };
  }
  const parsed = ConnectionHealthStatusSchema.safeParse(row.healthStatus);
  return {
    connectionId: row.id,
    status: parsed.success ? parsed.data : "unknown",
    reason: row.healthMessage ? safeReason(row.healthMessage) : null,
    checkedAt: isoTime(row.healthCheckedAt),
    lastSuccessAt: isoTime(row.healthLastSuccessAt),
  };
}

export function connectionHealthList(
  rows: readonly ConnectionHealthRow[],
): ConnectionHealthResult[] {
  return rows.map(connectionHealthDto);
}
