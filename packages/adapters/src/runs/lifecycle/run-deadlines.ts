import type { JobPublisher, SandboxProvider } from "@ella/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import {
  expireRunDeadline,
  readJsonColumn,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@ella/db";
import { getLogger } from "@ella/logging";
import { wakeRun } from "../wakeups/wake-run.js";
import {
  finishRunCancellation,
  StoredRunCancellationCleanupSchema,
} from "./run-cancellation-cleanup.js";

/** Durable createdAt-based expiry for rows that have no live attempt timer. */
export async function reconcileRunDeadlines(deps: {
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  events?: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
  now: Date;
  lifetimeMs: number;
  batchSize: number;
  maxPagesPerPass: number;
}): Promise<void> {
  const cutoff = new Date(deps.now.getTime() - deps.lifetimeMs);
  for (let page = 0; page < deps.maxPagesPerPass; page += 1) {
    // An explicit deadlineAt is due on its own. A null one still waits for createdAt.
    const runs = await deps.prisma.run.findMany({
      where: {
        AND: [
          {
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
          {
            OR: [{ createdAt: { lte: cutoff } }, { deadlineAt: { lte: deps.now } }],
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
        const stored = readJsonColumn(
          StoredRunCancellationCleanupSchema,
          expired.cleanup,
          { table: "run_control_requests", column: "cleanup", id: expired.controlRequestId },
          "reject",
        );
        const continuationRunId = await finishRunCancellation(
          { prisma: deps.prisma, jobs: deps.jobs, sandbox: deps.sandbox, events: deps.events },
          { spaceId: stored.spaceId, userId: stored.userId },
          {
            ...stored,
            eventSeqByThread: new Map(
              stored.eventSeqByThread.map((entry) => [entry.threadId, entry.eventSeq]),
            ),
          },
          expired.controlRequestId,
        );
        if (continuationRunId) await wakeRun(deps.jobs, continuationRunId);
      } catch (error) {
        getLogger().error("run deadline reconciliation", error);
      }
    }
    if (runs.length < deps.batchSize) return;
  }
}
