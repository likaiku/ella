import * as z from "zod";
import type { Prisma } from "../database/client.js";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";
import { IsolationError } from "../database/scope.js";
import { createPendingSteeringRun } from "../threads/thread-steering.js";
import { invokeBoundWorkflowRunTerminalHook } from "../workflows/workflow-run-terminal.js";

const TimeoutControlResultSchema = z
  .object({
    runId: z.string().min(1),
    status: z.literal("failed"),
    continuationRunId: z.string().min(1).nullable().optional(),
  })
  .strict();

/** Completes teardown and creates at most one timeout continuation in the caller's transaction. */
export async function completeRunCancellationCleanup(
  tx: Prisma.TransactionClient,
  input: {
    controlRequestId: string;
    spaceId: string;
    beforeComplete?: (tx: Prisma.TransactionClient) => Promise<void>;
  },
): Promise<string | null> {
  const selected = await tx.runControlRequest.findFirst({
    where: { id: input.controlRequestId, spaceId: input.spaceId },
    select: {
      id: true,
      runId: true,
      action: true,
      result: true,
      cleanupCompletedAt: true,
      run: { select: { botId: true, threadId: true, spaceId: true } },
    },
  });
  if (!selected || selected.run.spaceId !== input.spaceId) throw new IsolationError();
  if (selected.action !== "cancel" && selected.action !== "timeout") {
    throw new IsolationError();
  }

  await tx.$queryRaw`
    SELECT id FROM threads
    WHERE id = ${selected.run.threadId} AND "spaceId" = ${input.spaceId}
    FOR UPDATE
  `;
  const [bot] = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`
    SELECT id, "archivedAt" FROM bots
    WHERE id = ${selected.run.botId} AND "spaceId" = ${input.spaceId}
    FOR UPDATE
  `;
  if (!bot) throw new IsolationError();
  await tx.$queryRaw`
    SELECT id FROM run_control_requests
    WHERE id = ${input.controlRequestId} AND "spaceId" = ${input.spaceId}
    FOR UPDATE
  `;
  const request = await tx.runControlRequest.findFirst({
    where: { id: input.controlRequestId, spaceId: input.spaceId },
    select: {
      runId: true,
      action: true,
      result: true,
      cleanupCompletedAt: true,
      run: { select: { botId: true, threadId: true, spaceId: true } },
    },
  });
  if (!request || request.run.spaceId !== input.spaceId) throw new IsolationError();

  if (request.action === "timeout") {
    const result = readJsonColumn(
      TimeoutControlResultSchema,
      request.result,
      {
        table: "run_control_requests",
        column: "result",
        id: input.controlRequestId,
      },
      "reject",
    );
    if (result.runId !== request.runId) {
      throw new JsonColumnMismatchError({
        table: "run_control_requests",
        column: "result",
        id: input.controlRequestId,
      });
    }
    if (request.cleanupCompletedAt) return result.continuationRunId ?? null;

    await input.beforeComplete?.(tx);
    const continuationRunId = bot.archivedAt
      ? null
      : await createPendingSteeringRun(tx, {
          spaceId: input.spaceId,
          threadId: request.run.threadId,
          botId: request.run.botId,
        });
    const completed = await tx.runControlRequest.updateMany({
      where: { id: input.controlRequestId, spaceId: input.spaceId, cleanupCompletedAt: null },
      data: {
        cleanupCompletedAt: new Date(),
        result: { ...result, continuationRunId },
      },
    });
    if (completed.count !== 1) throw new IsolationError();
    await invokeBoundWorkflowRunTerminalHook(tx, {
      spaceId: input.spaceId,
      runId: request.runId,
      cleanupComplete: true,
      runStatusHint: "failed",
    });
    return continuationRunId;
  }

  if (request.action !== "cancel") throw new IsolationError();
  if (request.cleanupCompletedAt) return null;
  await input.beforeComplete?.(tx);
  const completed = await tx.runControlRequest.updateMany({
    where: { id: input.controlRequestId, spaceId: input.spaceId, cleanupCompletedAt: null },
    data: { cleanupCompletedAt: new Date() },
  });
  if (completed.count !== 1) throw new IsolationError();
  await invokeBoundWorkflowRunTerminalHook(tx, {
    spaceId: input.spaceId,
    runId: request.runId,
    cleanupComplete: true,
    runStatusHint: "cancelled",
  });
  return null;
}
