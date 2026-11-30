import type { JobPublisher, SandboxProvider } from "@ella/adapter-kit";
import type { Actor } from "@ella/contracts";
import { humanizeToolName } from "@ella/core";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import {
  completeRunCancellationCleanup,
  expireComputerExecutionLeases,
  IsolationError,
  JsonColumnMismatchError,
  Prisma,
  readJsonColumn,
  recordAuditEventInTransaction,
  reportJsonColumnOnce,
  runAsSystem,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@ella/db";
import { bestEffort, getLogger } from "@ella/logging";
import * as z from "zod";
import { cancelComputerRunWork } from "../../computers/computer-idle.js";
import { screenLeaseIdForRun } from "../../computers/computer-lifecycle.js";
import { toComputerRef } from "../../computers/screens/computer-support.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";
import type {
  ToolAuditContext,
  ToolExecutionAuditAction,
  ToolExecutionAuditStage,
} from "../tools/run-tool-audit.js";
import { toolAuditContextMetadata } from "../tools/run-tool-audit.js";
import { wakeRun } from "../wakeups/wake-run.js";
import { startRunsWaitingOnChat } from "./chat-wait.js";
import { startNextWaitingRun } from "./run-lifecycle.js";

const StableId = z.string().min(1);
const ComputerSchema = z
  .object({
    id: StableId,
    homeKey: StableId,
    kind: StableId,
    providerRef: StableId.nullable(),
  })
  .strict();
const LeaseSchema = z
  .object({
    computerId: StableId,
    botId: StableId,
    runId: StableId,
    fence: z.number().int().nonnegative(),
  })
  .strict();
const StoppedHelperSchema = z
  .object({
    id: StableId,
    userId: StableId,
    spaceId: StableId,
    botId: StableId,
    threadId: StableId,
    sourceMessageId: StableId.nullable(),
  })
  .strict();

/** Only durable references needed after the cancellation transaction has committed. */
export const StoredRunCancellationCleanupSchema = z
  .object({
    spaceId: StableId,
    userId: StableId,
    runIds: z.array(StableId),
    computers: z.array(ComputerSchema),
    leases: z.array(LeaseSchema),
    eventSeqByThread: z.array(
      z.object({ threadId: StableId, eventSeq: z.number().int().nonnegative() }).strict(),
    ),
    stoppedHelpers: z.array(StoppedHelperSchema),
  })
  .strict();

export type StoredRunCancellationCleanup = z.infer<typeof StoredRunCancellationCleanupSchema>;
export type RunCancellationCleanup = Omit<
  StoredRunCancellationCleanup,
  "spaceId" | "userId" | "eventSeqByThread"
> & {
  eventSeqByThread: Map<string, number>;
};

type CleanupDeps = {
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  jobs?: Pick<JobPublisher, "enqueue">;
  events?: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
};

type RecoveryCleanupDeps = CleanupDeps & { jobs: Pick<JobPublisher, "enqueue"> };

/** Builds the JSON snapshot explicitly, so run content can never enter the control row. */
export function storedRunCancellationCleanup(
  actor: Pick<Actor, "spaceId" | "userId">,
  cleanup: RunCancellationCleanup,
): StoredRunCancellationCleanup {
  return StoredRunCancellationCleanupSchema.parse({
    spaceId: actor.spaceId,
    userId: actor.userId,
    runIds: cleanup.runIds,
    computers: cleanup.computers,
    leases: cleanup.leases,
    eventSeqByThread: [...cleanup.eventSeqByThread].map(([threadId, eventSeq]) => ({
      threadId,
      eventSeq,
    })),
    stoppedHelpers: cleanup.stoppedHelpers.map((helper) => ({
      id: helper.id,
      userId: helper.userId,
      spaceId: helper.spaceId,
      botId: helper.botId,
      threadId: helper.threadId,
      sourceMessageId: helper.sourceMessageId,
    })),
  });
}

/** Settles a timeout whose terminal row and cleanup snapshot committed together. */
export async function finishRunTimeoutCleanup(
  deps: CleanupDeps,
  controlRequestId: string,
): Promise<string | null> {
  const request = await deps.prisma.runControlRequest.findUniqueOrThrow({
    where: { id: controlRequestId },
    select: { spaceId: true, actorId: true, action: true, cleanup: true },
  });
  if (request.action !== "timeout" || request.cleanup === null) {
    throw new IsolationError();
  }
  const stored = readJsonColumn(
    StoredRunCancellationCleanupSchema,
    request.cleanup,
    { table: "run_control_requests", column: "cleanup", id: controlRequestId },
    "reject",
  );
  return finishRunCancellation(
    deps,
    { spaceId: request.spaceId, userId: request.actorId },
    {
      ...stored,
      eventSeqByThread: new Map(
        stored.eventSeqByThread.map((entry) => [entry.threadId, entry.eventSeq]),
      ),
    },
    controlRequestId,
  );
}

/** Settles a committed cancellation. A request ID records success only after every required step. */
export async function finishRunCancellation(
  deps: CleanupDeps,
  actor: Pick<Actor, "spaceId" | "userId">,
  cleanup: RunCancellationCleanup,
  controlRequestId?: string,
): Promise<string | null> {
  if (deps.events) {
    for (const [threadId, eventSeq] of cleanup.eventSeqByThread) {
      await bestEffort(
        "run cancellation realtime notification",
        deps.events.notify(threadId, eventSeq),
      );
    }
    if (cleanup.runIds.length > 0)
      await bestEffort(
        "publish cancelled runs",
        deps.events.publishSpaceChange?.(actor.spaceId, "runs"),
      );
  }
  if (cleanup.stoppedHelpers.length > 0) {
    if (!deps.events) throw new Error("Thread events are required to settle stopped helpers");
    for (const helper of cleanup.stoppedHelpers) {
      await bestEffort(
        "stopped helper card",
        returnHelperOutcome({ prisma: deps.prisma, events: deps.events }, helper, {
          status: "stopped",
          text: "",
        }),
      );
    }
  }
  const computerById = new Map(cleanup.computers.map((computer) => [computer.id, computer]));
  const teardownTargets: Array<{
    computer: (typeof cleanup.computers)[number];
    botId: string;
    runId: string;
    lease: (typeof cleanup.leases)[number];
  }> = [];
  const seenTargets = new Set<string>();
  for (const lease of cleanup.leases) {
    const computer = computerById.get(lease.computerId);
    if (!computer) continue;
    const key = `${computer.id}:${lease.runId}`;
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    teardownTargets.push({ computer, botId: lease.botId, runId: lease.runId, lease });
  }
  const teardownResults = await Promise.allSettled(
    teardownTargets.map(async ({ computer, botId, runId, lease }) => {
      if (!computer.providerRef) return;
      const context = {
        operationId: "stop",
        traceId: "stop",
        spaceId: actor.spaceId,
        userId: actor.userId,
        botId,
        runId,
        screenLeaseId: screenLeaseIdForRun(lease, runId),
        cancelRunWork: true,
        signal: new AbortController().signal,
      };
      const ref = toComputerRef(computer);
      await cancelComputerRunWork(deps.sandbox, ref, computer.id, runId, context, {
        propagateErrors: true,
      });
      await deps.sandbox.releaseScreen?.(ref, context);
    }),
  );
  const failedTeardown = teardownResults.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failedTeardown) throw failedTeardown.reason;
  // A failed teardown or audit write keeps the lease live so no later run can claim the screen.
  let continuationRunId: string | null = null;
  if (controlRequestId) {
    continuationRunId = await withTransactionRetry(() =>
      deps.prisma.$transaction(
        (tx) =>
          completeRunCancellationCleanup(tx, {
            controlRequestId,
            spaceId: actor.spaceId,
            beforeComplete: async (cleanupTx) => {
              await expireComputerExecutionLeases(cleanupTx, {
                runId: { in: cleanup.runIds },
              });
              await recordCancelledEffectAudits(cleanupTx, actor, cleanup.runIds);
            },
          }),
        THREAD_LOCK_TRANSACTION_OPTIONS,
      ),
    );
  } else {
    await withTransactionRetry(() =>
      deps.prisma.$transaction(async (tx) => {
        await expireComputerExecutionLeases(tx, { runId: { in: cleanup.runIds } });
        await recordCancelledEffectAudits(tx, actor, cleanup.runIds);
      }),
    );
  }
  const jobs = deps.jobs;
  if (jobs) {
    const released = await deps.prisma.run.findMany({
      where: { id: { in: cleanup.runIds } },
      select: { id: true, botId: true, threadId: true },
    });
    for (const run of released) {
      // The settling caller wakes a timeout continuation after this cleanup returns.
      await startNextWaitingRun(
        { prisma: deps.prisma, jobs },
        run.botId,
        run.id,
        continuationRunId,
      );
      await startRunsWaitingOnChat({ prisma: deps.prisma, jobs }, run);
    }
  }
  return continuationRunId;
}

/**
 * What happened to a cancelled run's tool calls: a call that never started is cancelled, and one
 * whose work was torn down is cleaned. A refused write rolls back lease release and cleanup
 * completion, leaving the durable cleanup request available for recovery.
 */
async function recordCancelledEffectAudits(
  tx: Prisma.TransactionClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  runIds: readonly string[],
): Promise<void> {
  if (runIds.length === 0) return;
  const effects = await tx.externalEffect.findMany({
    where: {
      runId: { in: [...runIds] },
      spaceId: actor.spaceId,
      status: { in: ["intended", "approved", "executing"] },
    },
    select: {
      id: true,
      runId: true,
      kind: true,
      idempotencyKey: true,
      status: true,
      approvalDestination: true,
      approvalManifestVersion: true,
      approvalRequestHash: true,
      run: { select: { botId: true, threadId: true } },
    },
  });
  for (const effect of effects) {
    const cleaned = effect.status === "executing";
    const settled = await tx.externalEffect.updateMany({
      where: { id: effect.id, status: effect.status },
      data: {
        status: cleaned ? "uncertain" : "cancelled",
        result: cleaned
          ? {
              error: "Tool execution was stopped during cancellation; its outcome is unknown.",
              uncertain: true,
            }
          : {
              error: "Tool execution was cancelled during run cancellation.",
              cancelled: true,
            },
      },
    });
    // Completion and cancellation race on this row. Only the transition that won describes the
    // terminal lifecycle; a late handler cannot append a second one.
    if (settled.count !== 1) continue;
    const details: ToolAuditContext = {
      effectId: effect.id,
      effectKey: effect.idempotencyKey,
      cleanupState: cleaned ? "cleaned" : "cancelled",
      ...(effect.approvalManifestVersion !== null && {
        manifestVersion: effect.approvalManifestVersion,
        approvalManifestVersion: effect.approvalManifestVersion,
      }),
      ...(effect.approvalRequestHash && {
        requestHash: effect.approvalRequestHash,
        approvalRequestHash: effect.approvalRequestHash,
      }),
      ...(effect.approvalDestination && { destination: effect.approvalDestination }),
      ...(effect.approvalDestination && { approvalDestination: effect.approvalDestination }),
      approvalBotId: effect.run.botId,
      approvalToolName: effect.kind,
    };
    // Fixed summaries describe only the observed lifecycle transition, never arguments or results.
    const writeStage = async (action: ToolExecutionAuditAction) =>
      recordAuditEventInTransaction(tx, {
        action,
        actor: { type: "system", label: "run cancellation" },
        spaceId: actor.spaceId,
        target: { type: "tool", id: effect.kind, label: humanizeToolName(effect.kind) },
        outcome: "failure",
        runId: effect.runId,
        threadId: effect.run.threadId,
        metadata: {
          ...toolAuditContextMetadata(
            details,
            [],
            {
              botId: effect.run.botId,
              summary: cleaned
                ? "Tool execution was stopped during run cancellation."
                : "Tool execution was cancelled during run cancellation.",
            },
            action.slice("tool.".length) as ToolExecutionAuditStage,
          ),
        },
      });
    // Every cancelled call leaves a cancelled row; one that had started also leaves the
    // row saying its work was torn down.
    await writeStage("tool.cancelled");
    if (cleaned) await writeStage("tool.cleaned");
  }
}

/** At-least-once housekeeping for cancellations whose post-commit callback was lost. */
export async function recoverRunCancellationCleanups(
  deps: RecoveryCleanupDeps,
  options: { batchSize?: number } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new Error("Invalid cleanup batch size");
  const pending = await runAsSystem("recover run cancellation cleanups", () =>
    deps.prisma.runControlRequest.findMany({
      where: {
        action: { in: ["cancel", "timeout"] },
        cleanup: { not: Prisma.DbNull },
        cleanupCompletedAt: null,
      },
      select: {
        id: true,
        spaceId: true,
        actorId: true,
        cleanup: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: batchSize,
    }),
  );
  let completed = 0;
  for (const request of pending) {
    try {
      const stored = readJsonColumn(
        StoredRunCancellationCleanupSchema,
        request.cleanup,
        { table: "run_control_requests", column: "cleanup", id: request.id },
        "reject",
      );
      const continuationRunId = await runAsSystem("finish recovered run cancellation cleanup", () =>
        finishRunCancellation(
          deps,
          { spaceId: request.spaceId, userId: request.actorId },
          {
            ...stored,
            eventSeqByThread: new Map(
              stored.eventSeqByThread.map((entry) => [entry.threadId, entry.eventSeq]),
            ),
          },
          request.id,
        ),
      );
      if (continuationRunId) await wakeRun(deps.jobs, continuationRunId);
      completed += 1;
    } catch (error) {
      if (error instanceof JsonColumnMismatchError) {
        reportJsonColumnOnce("Cannot recover run cancellation cleanup", error.row);
      } else {
        getLogger().error("run cancellation cleanup recovery", { requestId: request.id, error });
      }
    }
  }
  return completed;
}
