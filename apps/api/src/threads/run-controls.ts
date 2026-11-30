import { createHash } from "node:crypto";
import type { RunCancellationCleanup } from "@ella/adapters";
import { storedRunCancellationCleanup } from "@ella/adapters";
import type { Actor } from "@ella/contracts";
import { RunFailureSchema } from "@ella/contracts";
import { ACTIVE_RUN_STATUSES, BACKGROUND_HELPER_TRIGGER, ClientError } from "@ella/core";
import type { Prisma, PrismaClient } from "@ella/db";
import {
  appendEventInTransaction,
  cancelRunsInTransaction,
  copyRunAgentBinding,
  IsolationError,
  isUniqueViolation,
  lockRunBots,
  readJsonColumn,
  readRunSandboxPolicy,
  spaceTakesWork,
  transientRunEventsWhere,
} from "@ella/db";
import * as z from "zod";
import { sandboxPolicySnapshotForBot } from "../sandbox/run-policy.js";

const RunCancellationResultSchema = z.object({
  runId: z.string(),
  status: z.enum(["cancelled", "not_active"]),
});
const RunRetryResultSchema = z.object({
  runId: z.string(),
  status: z.literal("queued"),
  retryRunId: z.string(),
});
const RunPauseResultSchema = z.object({
  runId: z.string(),
  status: z.literal("pausing"),
  generation: z.number().int().positive(),
});
const RunResumeResultSchema = z.object({
  runId: z.string(),
  status: z.literal("queued"),
  generation: z.number().int().positive(),
});

export class RunControlConflictError extends ClientError {
  constructor() {
    super("CONFLICT", "This idempotency key was already used for a different request.");
    this.name = "RunControlConflictError";
  }
}

type RunCancellationResult = z.infer<typeof RunCancellationResultSchema>;
type RunRetryResult = z.infer<typeof RunRetryResultSchema>;
type RunPauseResult = z.infer<typeof RunPauseResultSchema>;
type RunResumeResult = z.infer<typeof RunResumeResultSchema>;

function retryRefusal(): ClientError {
  return new ClientError(
    "CONFLICT",
    "This run cannot be retried until its failure and external effects are resolved.",
  );
}

function requestHash(runId: string, request?: string): string {
  return createHash("sha256").update(JSON.stringify({ runId, request })).digest("hex");
}

async function lockRunAfterThread(
  tx: Prisma.TransactionClient,
  actor: Actor,
  runId: string,
  activeBot: boolean,
): Promise<void> {
  const run = await tx.run.findFirst({
    where: {
      id: runId,
      spaceId: actor.spaceId,
      bot: { spaceId: actor.spaceId, ...(activeBot ? { archivedAt: null } : {}) },
      thread: { spaceId: actor.spaceId },
    },
    select: { threadId: true, botId: true },
  });
  if (!run) throw new IsolationError();
  await tx.$queryRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR UPDATE`;
  if (activeBot) {
    const bots = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bots
      WHERE id = ${run.botId} AND "spaceId" = ${actor.spaceId} AND "archivedAt" IS NULL
      FOR UPDATE
    `;
    if (bots.length === 0) throw new IsolationError();
  }
  await tx.$queryRaw`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`;
}

async function committedControlResult<T extends z.ZodType>(
  prisma: PrismaClient,
  actor: Actor,
  action: string,
  idempotencyKey: string,
  hash: string,
  schema: T,
): Promise<z.infer<T> | undefined> {
  const request = await prisma.runControlRequest.findUnique({
    where: {
      spaceId_actorId_action_idempotencyKey: {
        spaceId: actor.spaceId,
        actorId: actor.userId,
        action,
        idempotencyKey,
      },
    },
    select: { requestHash: true, result: true, spaceId: true, runId: true, id: true },
  });
  if (!request) return;
  if (request.requestHash !== hash) throw new RunControlConflictError();
  return readJsonColumn(
    schema,
    request.result,
    {
      table: "run_control_requests",
      column: "result",
      id: request.id,
    },
    "reject",
  );
}

export async function pauseSpaceRun(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; idempotencyKey: string },
  onCommitted?: () => Promise<void>,
): Promise<RunPauseResult> {
  const action = "pause";
  const hash = requestHash(input.runId, "user_pause");
  const repeated = await committedControlResult(
    prisma,
    actor,
    action,
    input.idempotencyKey,
    hash,
    RunPauseResultSchema,
  );
  if (repeated) return repeated;
  let notify = false;
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockRunAfterThread(tx, actor, input.runId, true);
      const run = await tx.run.findFirst({
        where: {
          id: input.runId,
          spaceId: actor.spaceId,
          bot: { spaceId: actor.spaceId, archivedAt: null },
          thread: { spaceId: actor.spaceId },
        },
        select: { id: true, status: true, pausedAt: true, pauseGeneration: true },
      });
      if (!run) throw new IsolationError();
      const prior = await tx.runControlRequest.findUnique({
        where: {
          spaceId_actorId_action_idempotencyKey: {
            spaceId: actor.spaceId,
            actorId: actor.userId,
            action,
            idempotencyKey: input.idempotencyKey,
          },
        },
        select: { requestHash: true, result: true, id: true },
      });
      if (prior) {
        if (prior.requestHash !== hash) throw new RunControlConflictError();
        return readJsonColumn(
          RunPauseResultSchema,
          prior.result,
          { table: "run_control_requests", column: "result", id: prior.id },
          "reject",
        );
      }
      if (run.pausedAt || !["leased", "running"].includes(run.status))
        throw new ClientError("CONFLICT", "This run is not available to pause.");
      const generation = run.pauseGeneration + 1;
      const result = { runId: run.id, status: "pausing" as const, generation };
      const requested = await tx.run.updateMany({
        where: { id: run.id, pausedAt: null, status: { in: ["leased", "running"] } },
        data: { pausedAt: new Date(), pauseGeneration: generation },
      });
      if (requested.count !== 1)
        throw new ClientError("CONFLICT", "This run is not available to pause.");
      await tx.runControlRequest.create({
        data: {
          spaceId: actor.spaceId,
          runId: run.id,
          actorId: actor.userId,
          action,
          idempotencyKey: input.idempotencyKey,
          requestHash: hash,
          result,
        },
      });
      notify = true;
      return result;
    });
    if (notify) await onCommitted?.();
    return result;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const result = await committedControlResult(
      prisma,
      actor,
      action,
      input.idempotencyKey,
      hash,
      RunPauseResultSchema,
    );
    if (!result) throw error;
    return result;
  }
}

export async function resumeSpaceRun(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; generation: number; idempotencyKey: string },
  onCommitted?: () => Promise<void>,
): Promise<RunResumeResult> {
  const action = "resume";
  const hash = requestHash(input.runId, `user_resume:${input.generation}`);
  const repeated = await committedControlResult(
    prisma,
    actor,
    action,
    input.idempotencyKey,
    hash,
    RunResumeResultSchema,
  );
  if (repeated) return repeated;
  let notify = false;
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockRunAfterThread(tx, actor, input.runId, true);
      const run = await tx.run.findFirst({
        where: {
          id: input.runId,
          spaceId: actor.spaceId,
          bot: { spaceId: actor.spaceId, archivedAt: null },
          thread: { spaceId: actor.spaceId },
        },
        select: {
          id: true,
          spaceId: true,
          threadId: true,
          botId: true,
          taskId: true,
          status: true,
          pausedAt: true,
          pauseGeneration: true,
        },
      });
      if (!run) throw new IsolationError();
      const prior = await tx.runControlRequest.findUnique({
        where: {
          spaceId_actorId_action_idempotencyKey: {
            spaceId: actor.spaceId,
            actorId: actor.userId,
            action,
            idempotencyKey: input.idempotencyKey,
          },
        },
        select: { requestHash: true, result: true, id: true },
      });
      if (prior) {
        if (prior.requestHash !== hash) throw new RunControlConflictError();
        return readJsonColumn(
          RunResumeResultSchema,
          prior.result,
          { table: "run_control_requests", column: "result", id: prior.id },
          "reject",
        );
      }
      if (
        run.status !== "waiting_input" ||
        !run.pausedAt ||
        run.pauseGeneration !== input.generation ||
        !(await spaceTakesWork(tx, run.spaceId))
      )
        throw new ClientError("CONFLICT", "This run is not paused at the requested checkpoint.");
      const result = { runId: run.id, status: "queued" as const, generation: input.generation };
      const resumed = await tx.run.updateMany({
        where: {
          id: run.id,
          status: "waiting_input",
          pausedAt: { not: null },
          pauseGeneration: input.generation,
        },
        data: { status: "queued", pausedAt: null, wakeAt: null },
      });
      if (resumed.count !== 1)
        throw new ClientError("CONFLICT", "This run is not paused at the requested checkpoint.");
      await tx.task.update({ where: { id: run.taskId }, data: { status: "queued" } });
      await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: run.threadId,
        botId: run.botId,
        runId: run.id,
        type: "run.resumed",
        payloadVersion: 1,
        actorType: "user",
        actorId: actor.userId,
        traceId: run.id,
        payload: { generation: input.generation, reasonCode: "user_resume" },
      });
      await tx.runControlRequest.create({
        data: {
          spaceId: actor.spaceId,
          runId: run.id,
          actorId: actor.userId,
          action,
          idempotencyKey: input.idempotencyKey,
          requestHash: hash,
          result,
        },
      });
      notify = true;
      return result;
    });
    if (notify) await onCommitted?.();
    return result;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const result = await committedControlResult(
      prisma,
      actor,
      action,
      input.idempotencyKey,
      hash,
      RunResumeResultSchema,
    );
    if (!result) throw error;
    return result;
  }
}

export async function retrySpaceRun(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; idempotencyKey: string },
  onCommitted?: (result: { retryRunId: string }) => Promise<void>,
): Promise<RunRetryResult> {
  const action = "retry";
  const hash = requestHash(input.runId, "manual_retry");
  const repeated = await committedControlResult(
    prisma,
    actor,
    action,
    input.idempotencyKey,
    hash,
    RunRetryResultSchema,
  );
  if (repeated) return repeated;

  const apply = async (tx: Prisma.TransactionClient) => {
    await lockRunAfterThread(tx, actor, input.runId, true);
    const run = await tx.run.findFirst({
      where: {
        id: input.runId,
        spaceId: actor.spaceId,
        bot: { spaceId: actor.spaceId, archivedAt: null },
        thread: { spaceId: actor.spaceId },
      },
      select: {
        id: true,
        taskId: true,
        spaceId: true,
        userId: true,
        botId: true,
        threadId: true,
        trigger: true,
        sourceMessageId: true,
        status: true,
        retryOfRunId: true,
        sandboxPolicySnapshot: true,
        modelProvider: true,
        modelId: true,
        thinkingLevel: true,
        modelPinned: true,
        agentRevisionId: true,
        agentConfigDigest: true,
        agentConfigSchemaVersion: true,
        agentRevisionNumber: true,
        agentBindingStatus: true,
        agentBoundAt: true,
      },
    });
    if (!run) throw new IsolationError();
    const prior = await tx.runControlRequest.findUnique({
      where: {
        spaceId_actorId_action_idempotencyKey: {
          spaceId: actor.spaceId,
          actorId: actor.userId,
          action,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { requestHash: true, result: true, id: true },
    });
    if (prior) {
      if (prior.requestHash !== hash) throw new RunControlConflictError();
      return {
        result: readJsonColumn(
          RunRetryResultSchema,
          prior.result,
          { table: "run_control_requests", column: "result", id: prior.id },
          "reject",
        ),
      };
    }
    if (
      run.status !== "failed" ||
      run.retryOfRunId ||
      (await tx.run.count({ where: { retryOfRunId: run.id } })) > 0 ||
      (await tx.runControlRequest.findFirst({
        where: { runId: run.id, action: "timeout", cleanupCompletedAt: null },
        select: { id: true },
      })) ||
      !(await spaceTakesWork(tx, run.spaceId))
    )
      throw retryRefusal();
    const failureEvent = await tx.event.findFirst({
      where: { runId: run.id, type: "run.failed", payloadVersion: 1 },
      orderBy: { seq: "desc" },
      select: { payload: true, id: true },
    });
    if (failureEvent) {
      const failure = readJsonColumn(
        RunFailureSchema,
        failureEvent.payload,
        { table: "events", column: "payload", id: failureEvent.id },
        "reject",
      );
      if (!failure.retryable) throw retryRefusal();
    }
    const effects = await tx.externalEffect.count({ where: { runId: run.id } });
    if (effects > 0) throw retryRefusal();
    const task = await tx.task.findUniqueOrThrow({
      where: { id: run.taskId },
      select: { prompt: true },
    });
    const retryTask = await tx.task.create({
      data: {
        spaceId: run.spaceId,
        userId: run.userId,
        botId: run.botId,
        threadId: run.threadId,
        prompt: task.prompt,
        status: "queued",
      },
    });
    const retryRun = await tx.run.create({
      data: {
        ...copyRunAgentBinding(run),
        spaceId: run.spaceId,
        userId: run.userId,
        botId: run.botId,
        threadId: run.threadId,
        taskId: retryTask.id,
        status: "queued",
        trigger: run.trigger,
        sourceMessageId: run.sourceMessageId,
        retryOfRunId: run.id,
        sandboxPolicySnapshot: run.sandboxPolicySnapshot
          ? readRunSandboxPolicy(run.sandboxPolicySnapshot, {
              table: "runs",
              column: "sandboxPolicySnapshot",
              id: run.id,
            })
          : await sandboxPolicySnapshotForBot(tx, run.botId),
        ...(run.modelPinned
          ? {
              modelProvider: run.modelProvider,
              modelId: run.modelId,
              thinkingLevel: run.thinkingLevel,
              modelPinned: true,
            }
          : {}),
      },
    });
    const retryAt = new Date().toISOString();
    await appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      type: "run.retry.scheduled",
      runId: run.id,
      payloadVersion: 1,
      payload: { attempt: 1, retryAt, reasonCode: "manual_retry", retryOfRunId: retryRun.id },
      actorType: "user",
      actorId: actor.userId,
      traceId: retryRun.id,
    });
    const result = { runId: run.id, status: "queued" as const, retryRunId: retryRun.id };
    await tx.runControlRequest.create({
      data: {
        spaceId: run.spaceId,
        runId: run.id,
        actorId: actor.userId,
        action,
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
        result,
      },
    });
    return { result, committed: { retryRunId: retryRun.id } };
  };

  try {
    const committed = await prisma.$transaction(apply);
    if (committed.committed) await onCommitted?.(committed.committed);
    return committed.result;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const result = await committedControlResult(
      prisma,
      actor,
      action,
      input.idempotencyKey,
      hash,
      RunRetryResultSchema,
    );
    if (!result) throw error;
    return result;
  }
}

export async function cancelSpaceRun(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; idempotencyKey: string; reasonCode?: string },
  onCommitted?: (cleanup: RunCancellationCleanup, controlRequestId: string) => Promise<unknown>,
): Promise<RunCancellationResult> {
  const action = "cancel";
  const reasonCode = input.reasonCode ?? "user_stop";
  const hash = requestHash(input.runId, reasonCode);
  const repeated = await committedControlResult(
    prisma,
    actor,
    action,
    input.idempotencyKey,
    hash,
    RunCancellationResultSchema,
  );
  if (repeated) return repeated;

  const apply = async (tx: Prisma.TransactionClient) => {
    const root = await tx.run.findFirst({
      where: {
        id: input.runId,
        spaceId: actor.spaceId,
        bot: { spaceId: actor.spaceId },
        thread: { spaceId: actor.spaceId },
      },
      select: { threadId: true, botId: true },
    });
    if (!root) throw new IsolationError();
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${root.threadId} FOR UPDATE`;
    const childThreads = await tx.run.findMany({
      where: {
        spaceId: actor.spaceId,
        delegatedFromRunId: input.runId,
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      select: { threadId: true },
      distinct: ["threadId"],
    });
    const threadIds = [...new Set([root.threadId, ...childThreads.map((child) => child.threadId)])];
    for (const threadId of threadIds.sort()) {
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    }
    const delegatedBots = await tx.run.findMany({
      where: {
        spaceId: actor.spaceId,
        delegatedFromRunId: input.runId,
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      select: { botId: true },
      distinct: ["botId"],
    });
    await lockRunBots(tx, {
      spaceId: actor.spaceId,
      botIds: [root.botId, ...delegatedBots.map((child) => child.botId)],
    });
    await tx.$queryRaw`SELECT id FROM runs WHERE id = ${input.runId} FOR UPDATE`;
    const run = await tx.run.findFirst({
      where: {
        id: input.runId,
        spaceId: actor.spaceId,
        bot: { spaceId: actor.spaceId },
        thread: { spaceId: actor.spaceId },
      },
      select: { id: true, botId: true, threadId: true, status: true },
    });
    if (!run) throw new IsolationError();
    const prior = await tx.runControlRequest.findUnique({
      where: {
        spaceId_actorId_action_idempotencyKey: {
          spaceId: actor.spaceId,
          actorId: actor.userId,
          action,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { requestHash: true, result: true, id: true },
    });
    if (prior) {
      if (prior.requestHash !== hash) throw new RunControlConflictError();
      return {
        result: readJsonColumn(
          RunCancellationResultSchema,
          prior.result,
          {
            table: "run_control_requests",
            column: "result",
            id: prior.id,
          },
          "reject",
        ),
        cancelled: false,
      };
    }
    if (!ACTIVE_RUN_STATUSES.includes(run.status as (typeof ACTIVE_RUN_STATUSES)[number])) {
      const result = { runId: run.id, status: "not_active" as const };
      await tx.runControlRequest.create({
        data: {
          spaceId: actor.spaceId,
          runId: run.id,
          actorId: actor.userId,
          action,
          idempotencyKey: input.idempotencyKey,
          requestHash: hash,
          result,
        },
      });
      return { result, cancelled: false };
    }
    const candidates = await tx.run.findMany({
      where: {
        spaceId: actor.spaceId,
        status: { in: [...ACTIVE_RUN_STATUSES] },
        OR: [{ id: run.id }, { delegatedFromRunId: run.id }],
      },
      select: {
        id: true,
        taskId: true,
        userId: true,
        spaceId: true,
        botId: true,
        threadId: true,
        trigger: true,
        sourceMessageId: true,
        routineId: true,
        routine: { select: { name: true } },
      },
    });
    const childRunIds = candidates
      .map((candidate) => candidate.id)
      .filter((id) => id !== run.id)
      .sort();
    for (const childRunId of childRunIds) {
      await tx.$queryRaw`SELECT id FROM runs WHERE id = ${childRunId} FOR UPDATE`;
    }
    const cancelled = await cancelRunsInTransaction(tx, candidates, new Date());
    const runIds = cancelled.map((cancelledRun) => cancelledRun.id);
    const leases = runIds.length
      ? await tx.computerExecutionLease.findMany({
          where: { runId: { in: runIds } },
          select: { computerId: true, botId: true, runId: true, fence: true },
        })
      : [];
    const computers = leases.length
      ? await tx.computer.findMany({
          where: { id: { in: [...new Set(leases.map((lease) => lease.computerId))] } },
          select: { id: true, homeKey: true, kind: true, providerRef: true },
        })
      : [];
    const eventSeqByThread = new Map<string, number>();
    for (const cancelledRun of cancelled) {
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: cancelledRun.threadId,
        botId: cancelledRun.botId,
        type: "run.cancelled",
        runId: cancelledRun.id,
        payloadVersion: 1,
        payload: { reasonCode, requestedBy: "user" },
        actorType: "user",
        actorId: actor.userId,
        traceId: cancelledRun.id,
      });
      eventSeqByThread.set(cancelledRun.threadId, event.seq);
    }
    await tx.event.deleteMany({
      where: {
        runId: { in: runIds },
        ...transientRunEventsWhere(),
      },
    });
    const result = { runId: run.id, status: "cancelled" as const };
    const cleanup: RunCancellationCleanup = {
      runIds,
      computers,
      leases,
      eventSeqByThread,
      stoppedHelpers: cancelled.filter(
        (cancelledRun) => cancelledRun.trigger === BACKGROUND_HELPER_TRIGGER,
      ),
    };
    const request = await tx.runControlRequest.create({
      data: {
        spaceId: actor.spaceId,
        runId: run.id,
        actorId: actor.userId,
        action,
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
        result,
        cleanup: storedRunCancellationCleanup(actor, cleanup),
      },
    });
    return { result, cleanup, controlRequestId: request.id };
  };

  try {
    const committed = await prisma.$transaction(apply);
    if (committed.cleanup) await onCommitted?.(committed.cleanup, committed.controlRequestId);
    return committed.result;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const result = await committedControlResult(
      prisma,
      actor,
      action,
      input.idempotencyKey,
      hash,
      RunCancellationResultSchema,
    );
    if (!result) throw error;
    return result;
  }
}
