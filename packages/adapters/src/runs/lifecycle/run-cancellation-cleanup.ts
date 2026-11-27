import type { SandboxProvider } from "@ella/adapter-kit";
import type { Actor } from "@ella/contracts";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import {
  expireComputerExecutionLeases,
  JsonColumnMismatchError,
  Prisma,
  readJsonColumn,
  reportJsonColumnOnce,
  runAsSystem,
} from "@ella/db";
import { bestEffort, getLogger } from "@ella/logging";
import * as z from "zod";
import { cancelComputerRunWork } from "../../computers/computer-idle.js";
import { screenLeaseIdForRun } from "../../computers/computer-lifecycle.js";
import { toComputerRef } from "../../computers/screens/computer-support.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";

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
  events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
};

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

/** Settles a committed cancellation. A request ID records success only after every required step. */
export async function finishRunCancellation(
  deps: CleanupDeps,
  actor: Pick<Actor, "spaceId" | "userId">,
  cleanup: RunCancellationCleanup,
  controlRequestId?: string,
): Promise<void> {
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
  for (const helper of cleanup.stoppedHelpers) {
    await bestEffort(
      "stopped helper card",
      returnHelperOutcome(deps, helper, { status: "stopped", text: "" }),
    );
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
  try {
    await Promise.all(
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
        await bestEffort(
          "release cancelled run screen",
          deps.sandbox.releaseScreen?.(ref, context),
        );
      }),
    );
  } finally {
    // This failure must remain visible so recovery leaves the control row pending.
    await expireComputerExecutionLeases(deps.prisma, { runId: { in: cleanup.runIds } });
  }
  if (controlRequestId)
    await deps.prisma.runControlRequest.updateMany({
      where: { id: controlRequestId, spaceId: actor.spaceId, cleanupCompletedAt: null },
      data: { cleanupCompletedAt: new Date() },
    });
}

/** At-least-once housekeeping for cancellations whose post-commit callback was lost. */
export async function recoverRunCancellationCleanups(
  deps: CleanupDeps,
  options: { batchSize?: number } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new Error("Invalid cleanup batch size");
  const pending = await runAsSystem("recover run cancellation cleanups", () =>
    deps.prisma.runControlRequest.findMany({
      where: { action: "cancel", cleanup: { not: Prisma.DbNull }, cleanupCompletedAt: null },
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
      await runAsSystem("finish recovered run cancellation cleanup", () =>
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
