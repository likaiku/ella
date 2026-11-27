import type { JobPublisher } from "@ella/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import { expireRunDeadline, THREAD_LOCK_TRANSACTION_OPTIONS, withTransactionRetry } from "@ella/db";
import { getLogger } from "@ella/logging";
import { wakeRun } from "../wakeups/wake-run.js";

/** Durable createdAt-based expiry for rows that have no live attempt timer. */
export async function reconcileRunDeadlines(deps: {
  prisma: PrismaClient;
  jobs: JobPublisher;
  events?: ThreadEvents;
  now: Date;
  lifetimeMs: number;
  batchSize: number;
  maxPagesPerPass: number;
}): Promise<void> {
  const cutoff = new Date(deps.now.getTime() - deps.lifetimeMs);
  for (let page = 0; page < deps.maxPagesPerPass; page += 1) {
    const runs = await deps.prisma.run.findMany({
      where: {
        createdAt: { lte: cutoff },
        OR: [
          {
            status: { in: ["queued", "waiting_input", "waiting_takeover"] },
            leaseOwner: null,
          },
          {
            status: { in: ["leased", "running"] },
            leaseExpiresAt: { lte: deps.now },
          },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: deps.batchSize,
      select: {
        id: true,
        status: true,
        createdAt: true,
        leaseExpiresAt: true,
        spaceId: true,
        threadId: true,
      },
    });
    for (const run of runs) {
      try {
        const expired = await withTransactionRetry(() =>
          deps.prisma.$transaction(
            (tx) =>
              expireRunDeadline(tx, {
                runId: run.id,
                threadId: run.threadId,
                status: run.status as Parameters<typeof expireRunDeadline>[1]["status"],
                createdAt: run.createdAt,
                leaseExpiresAt: run.leaseExpiresAt,
                now: deps.now,
              }),
            THREAD_LOCK_TRANSACTION_OPTIONS,
          ),
        );
        if (!expired) continue;
        await deps.events?.notify(run.threadId, expired.seq).catch((error) => {
          getLogger().error("run deadline realtime notification", error);
        });
        await deps.events?.publishSpaceChange?.(run.spaceId, "runs");
        if (expired.continuationRunId) await wakeRun(deps.jobs, expired.continuationRunId);
      } catch (error) {
        getLogger().error("run deadline reconciliation", error);
      }
    }
    if (runs.length < deps.batchSize) return;
  }
}
