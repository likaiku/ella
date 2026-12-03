import type { PrismaClient } from "@ella/db";
import { LeaseHeldError, withLease } from "@ella/db";

// Renewable leases allow long operations and return a crashed process's slot to the connection.
const MCP_OPERATION_LEASE_MS = 30_000;

export class McpConnectionBusyError extends Error {
  constructor() {
    super("All concurrent slots for this connection are in use.");
  }
}

export async function withMcpConnectionPermit<T>(
  prisma: PrismaClient,
  serverId: string,
  maxConcurrent: number | undefined,
  signal: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (maxConcurrent === undefined) return operation(signal);

  for (let slot = 0; slot < maxConcurrent; slot++) {
    const key = `mcp-operation:${serverId}:${slot}`;
    let started = false;
    try {
      return await withLease(prisma, key, { signal, ttlMs: MCP_OPERATION_LEASE_MS }, (lease) => {
        started = true;
        return operation(lease.signal);
      });
    } catch (error) {
      if (started || !(error instanceof LeaseHeldError) || error.key !== key) throw error;
    }
  }
  throw new McpConnectionBusyError();
}
