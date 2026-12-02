import type { Connection } from "@ella/contracts";
import { connectionLifecycle, integrationHealthForLifecycle } from "@ella/contracts";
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
