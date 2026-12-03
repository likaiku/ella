import { MCP_CIRCUIT_WAITING } from "@ella/contracts";
import type { HeldLease, McpCircuitPolicy, McpServer, PrismaClient } from "@ella/db";
import { LeaseHeldError, LeaseLostError, mcpServerCircuitStore, withLease } from "@ella/db";
import { bestEffort } from "@ella/logging";

const RECOVERY_LEASE_MS = 30_000;

export type McpCircuitErrorKind = "outage" | "reachable" | "ignore";

export class McpCircuitOpenError extends Error {
  constructor(readonly retryAt: number) {
    super(MCP_CIRCUIT_WAITING);
  }
}

type Connection = Pick<McpServer, "id" | "revision" | "integrationId" | "userId">;
type Operation<T> = (signal: AbortSignal) => Promise<T>;
type RecoveryProbe = { check: Operation<number>; checked: (toolCount: number) => Promise<void> };

export class McpCircuitBreaker {
  private readonly store: ReturnType<typeof mcpServerCircuitStore>;

  constructor(
    private readonly prisma: PrismaClient,
    policy: McpCircuitPolicy,
    private readonly onChange?: (server: Connection) => Promise<void>,
  ) {
    this.store = mcpServerCircuitStore(prisma, policy);
  }

  async run<T>(
    server: Connection,
    signal: AbortSignal,
    classify: (error: unknown) => McpCircuitErrorKind,
    operation: Operation<T>,
    options: { recoveryProbe?: RecoveryProbe; didReach?: (result: T) => boolean },
  ): Promise<T> {
    for (;;) {
      signal.throwIfAborted();
      const state = await this.store.read(server);
      if (!state.openUntil) {
        return this.observe(
          server,
          state.generation,
          signal,
          classify,
          operation,
          options.didReach,
        );
      }
      if (state.waiting) throw new McpCircuitOpenError(state.openUntil.getTime());

      const key = `mcp-circuit:${server.id}:${server.revision}`;
      let checking = false;
      try {
        const recovered = await withLease(
          this.prisma,
          key,
          { signal, ttlMs: RECOVERY_LEASE_MS },
          async (lease) => {
            const current = await this.store.read(server);
            if (!current.openUntil) return { kind: "resume" } as const;
            if (current.waiting) throw new McpCircuitOpenError(current.openUntil.getTime());

            checking = true;
            this.notify(server);
            const { recoveryProbe } = options;
            if (recoveryProbe) {
              const toolCount = await this.recover(
                server,
                current.generation,
                lease,
                classify,
                recoveryProbe.check,
              );
              await recoveryProbe.checked(toolCount);
              return { kind: "resume" } as const;
            }
            // An explicit health check is already a read-only probe.
            const value = await this.recover(
              server,
              current.generation,
              lease,
              classify,
              operation,
            );
            return { kind: "result", value } as const;
          },
        );
        if (recovered.kind === "result") return recovered.value;
      } catch (error) {
        if (
          !(error instanceof LeaseHeldError || error instanceof LeaseLostError) ||
          error.key !== key
        )
          throw error;
        const lease = await this.prisma.lease.findFirst({
          where: { key },
          select: { expiresAt: true },
        });
        throw new McpCircuitOpenError(lease?.expiresAt.getTime() ?? Date.now());
      } finally {
        if (checking) this.notify(server);
      }
    }
  }

  private async observe<T>(
    server: Connection,
    generation: number,
    signal: AbortSignal,
    classify: (error: unknown) => McpCircuitErrorKind,
    operation: Operation<T>,
    didReach?: (result: T) => boolean,
  ): Promise<T> {
    let kind: McpCircuitErrorKind = "ignore";
    try {
      const result = await operation(signal);
      if (didReach?.(result) ?? true) kind = "reachable";
      return result;
    } catch (error) {
      kind = classify(error);
      throw error;
    } finally {
      // An accounting failure must never change the outcome of an operation already sent.
      if (!signal.aborted && kind === "outage") {
        await bestEffort(
          "record MCP circuit failure",
          this.store.recordClosedFailure(server, generation).then((opened) => {
            if (opened) this.notify(server);
          }),
        );
      } else if (!signal.aborted && kind === "reachable") {
        await bestEffort(
          "reset MCP circuit failures",
          this.store.resetClosedFailures(server, generation),
        );
      }
    }
  }

  private async recover<T>(
    server: Connection,
    generation: number,
    lease: HeldLease,
    classify: (error: unknown) => McpCircuitErrorKind,
    probe: Operation<T>,
  ): Promise<T> {
    let value: T;
    try {
      value = await probe(lease.signal);
    } catch (error) {
      lease.signal.throwIfAborted();
      const kind = classify(error);
      if (kind !== "ignore")
        await this.finish(server, generation, lease, kind === "outage" ? "reopen" : "close");
      throw error;
    }
    lease.signal.throwIfAborted();
    await this.finish(server, generation, lease, "close");
    return value;
  }

  private notify(server: Connection): void {
    if (this.onChange) void bestEffort("publish MCP circuit change", this.onChange(server));
  }

  private async finish(
    server: Connection,
    generation: number,
    lease: HeldLease,
    outcome: "close" | "reopen",
  ): Promise<void> {
    if (!(await this.store.finishRecovery(server, generation, lease, outcome))) {
      throw new McpCircuitOpenError(Date.now());
    }
  }
}
