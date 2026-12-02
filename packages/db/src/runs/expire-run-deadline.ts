import type { RunFailurePayload } from "@ella/contracts";
import { ACTIVE_RUN_STATUSES, RUN_DEADLINE_FAILURE } from "@ella/core";
import type { Prisma } from "../database/client.js";
import { appendEventInTransaction, transientRunEventsWhere } from "../threads/events.js";
import { discardAnsweredSteering } from "../threads/thread-steering.js";
import { invokeBoundWorkflowRunTerminalHook } from "../workflows/workflow-run-terminal.js";
import { lockRunBots } from "./cancel-runs.js";
import { clearEndedRunState } from "./run-secrets.js";
import { createRunTimeoutCleanup } from "./run-timeout-cleanup.js";

export type RunDeadlineStatus =
  | "queued"
  | "waiting_input"
  | "waiting_takeover"
  | "leased"
  | "running";

export interface ExpireRunDeadlineInput {
  runId: string;
  threadId: string;
  status: RunDeadlineStatus;
  createdAt: Date;
  leaseExpiresAt: Date | null;
  now: Date;
  failure?: RunFailurePayload;
}

export interface ExpireRunDeadlineResult {
  seq: number;
  cleanup: Prisma.JsonValue;
  controlRequestId: string;
}

/**
 * Fail a run whose immutable product lifetime ended without an active attempt owner. Live leases
 * are fenced here; queued and confirmed paused rows have no attempt timer and need this durable
 * safety net. The transaction uses the same cleanup and strict terminal event as run finalization.
 */
export async function expireRunDeadline(
  tx: Prisma.TransactionClient,
  input: ExpireRunDeadlineInput,
): Promise<ExpireRunDeadlineResult | null> {
  await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
  const current = await tx.run.findUnique({
    where: { id: input.runId },
    select: {
      status: true,
      createdAt: true,
      leaseOwner: true,
      leaseExpiresAt: true,
      spaceId: true,
      threadId: true,
      botId: true,
    },
  });
  if (!current || current.status !== input.status || current.threadId !== input.threadId)
    return null;
  if (current.createdAt.getTime() !== input.createdAt.getTime()) return null;
  const leased = input.status === "leased" || input.status === "running";
  if (leased) {
    if (!current.leaseExpiresAt || current.leaseExpiresAt > input.now) return null;
    if (current.leaseExpiresAt.getTime() !== input.leaseExpiresAt?.getTime()) return null;
  } else if (current.leaseOwner !== null) {
    return null;
  }
  await lockRunBots(tx, { spaceId: current.spaceId, botIds: [current.botId] });
  const failure = input.failure ?? RUN_DEADLINE_FAILURE;
  const failed = await tx.run.updateMany({
    where: {
      id: input.runId,
      status: input.status,
      createdAt: current.createdAt,
      ...(leased ? { leaseExpiresAt: current.leaseExpiresAt } : { leaseOwner: null }),
    },
    data: {
      status: "failed",
      error: failure.userSummary,
      completedAt: input.now,
      leaseOwner: null,
      leaseExpiresAt: null,
      pausedAt: null,
      wakeAt: null,
    },
  });
  if (failed.count !== 1) return null;
  await clearEndedRunState(tx, [input.runId]);
  await tx.attempt.updateMany({
    where: {
      runId: input.runId,
      status: { in: ["running", "waiting_input", "waiting_takeover"] },
    },
    data: { status: "failed", error: failure.userSummary, finishedAt: input.now },
  });
  const run = await tx.run.findUniqueOrThrow({
    where: { id: input.runId },
    select: {
      spaceId: true,
      threadId: true,
      botId: true,
      userId: true,
      id: true,
      taskId: true,
      sourceMessage: { select: { seq: true } },
    },
  });
  const sibling = await tx.run.findFirst({
    where: {
      taskId: run.taskId,
      id: { not: input.runId },
      status: { in: [...ACTIVE_RUN_STATUSES] },
    },
    select: { id: true },
  });
  if (!sibling) {
    await tx.task.updateMany({
      where: { id: run.taskId, spaceId: run.spaceId, threadId: run.threadId, botId: run.botId },
      data: { status: "failed" },
    });
  }
  await discardAnsweredSteering(tx, { threadId: run.threadId, runId: run.id });
  await tx.steeringMessage.updateMany({
    where: {
      runId: input.runId,
      ...(run.sourceMessage ? { message: { seq: { gt: run.sourceMessage.seq } } } : {}),
    },
    data: { runId: null },
  });
  const event = await appendEventInTransaction(tx, {
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId: input.runId,
    type: "run.failed",
    payloadVersion: 1,
    payload: failure,
    actorType: "system",
    actorId: input.runId,
    traceId: input.runId,
  });
  await tx.event.deleteMany({
    where: { runId: input.runId, ...transientRunEventsWhere() },
  });
  const { cleanup, controlRequestId } = await createRunTimeoutCleanup(tx, {
    runId: input.runId,
    eventSeq: event.seq,
  });
  await invokeBoundWorkflowRunTerminalHook(tx, {
    spaceId: run.spaceId,
    runId: input.runId,
    cleanupComplete: false,
    runStatusHint: "failed",
  });
  return { seq: event.seq, cleanup, controlRequestId };
}
