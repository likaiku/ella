import { expireComputerExecutionLeases } from "../computers/computers.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "../database/transaction-retry.js";
import { encryptText } from "../encryption/content-crypto.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import { appendEventInTransaction, transientRunEventsWhere } from "../threads/events.js";
import {
  RUN_TURN_CHECKPOINT_KIND,
  saveRunTurnCheckpointInTransaction,
} from "./run-turn-checkpoint.js";

export type RunPauseLease = {
  runId: string;
  spaceId: string;
  threadId: string;
  botId: string;
  workerId: string;
  fence: number;
  attemptId: string;
  checkpoint: string;
};

/** Commit the checkpoint and paused lifecycle together, only for the requesting lease. */
export async function completeRunPause(
  prisma: PrismaClient,
  input: RunPauseLease,
): Promise<{ threadId: string; seq: number } | null> {
  const encryption = contentEncryptionOf(prisma);
  const result = encryption?.ring.encryptWrites
    ? encryptText(
        await encryption.ring.current(input.spaceId),
        {
          table: "external_effects",
          column: "result",
          rowId: JSON.stringify([RUN_TURN_CHECKPOINT_KIND, input.runId]),
          owner: input.runId,
        },
        input.checkpoint,
      )
    : input.checkpoint;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM runs
      WHERE id = ${input.runId}
        AND "spaceId" = ${input.spaceId}
        AND "threadId" = ${input.threadId}
        AND "botId" = ${input.botId}
        AND status = 'running'
        AND "leaseOwner" = ${input.workerId}
        AND "leaseFence" = ${input.fence}
        AND "pausedAt" IS NOT NULL
      FOR UPDATE
    `;
    if (!locked) return null;
    await saveRunTurnCheckpointInTransaction(
      tx,
      { id: input.runId, spaceId: input.spaceId },
      input.workerId,
      input.fence,
      result,
    );
    const paused = await tx.run.updateMany({
      where: {
        id: input.runId,
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        status: "running",
        leaseOwner: input.workerId,
        leaseFence: input.fence,
        pausedAt: { not: null },
      },
      data: { status: "waiting_input", leaseOwner: null, leaseExpiresAt: null },
    });
    if (paused.count !== 1) return null;
    const now = new Date();
    const attempt = await tx.attempt.updateMany({
      where: { id: input.attemptId, runId: input.runId, fence: input.fence, status: "running" },
      data: { status: "completed", finishedAt: now },
    });
    if (attempt.count !== 1) throw new Error("Active run attempt was not available to pause");
    const run = await tx.run.findUniqueOrThrow({ where: { id: input.runId } });
    await tx.task.update({ where: { id: run.taskId }, data: { status: "waiting_input" } });
    await expireComputerExecutionLeases(tx, { runId: input.runId });
    const event = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      runId: input.runId,
      type: "run.paused",
      payloadVersion: 1,
      actorType: "system",
      actorId: input.runId,
      traceId: input.runId,
      payload: { generation: run.pauseGeneration, reasonCode: "user_pause" },
    });
    await tx.event.deleteMany({ where: { runId: input.runId, ...transientRunEventsWhere() } });
    return { threadId: event.threadId, seq: event.seq };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** An expired lease cannot confirm a pause; let ordinary recovery claim the run. */
export async function clearCrashedPauseRequests(
  tx: Pick<Prisma.TransactionClient, "run">,
  runIds: readonly string[],
  now: Date,
): Promise<void> {
  if (runIds.length === 0) return;
  await tx.run.updateMany({
    where: {
      id: { in: [...runIds] },
      status: { in: ["leased", "running"] },
      leaseExpiresAt: { lte: now },
      pausedAt: { not: null },
    },
    data: { pausedAt: null },
  });
}
