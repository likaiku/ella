import type { Prisma } from "../database/client.js";

/** Records the teardown work in the same transaction that fails a timed-out run. */
export async function createRunTimeoutCleanup(
  tx: Prisma.TransactionClient,
  input: { runId: string; eventSeq: number },
) {
  const run = await tx.run.findUniqueOrThrow({
    where: { id: input.runId },
    select: { spaceId: true, threadId: true, botId: true, userId: true },
  });
  const leases = await tx.computerExecutionLease.findMany({
    where: { runId: input.runId },
    select: {
      computerId: true,
      botId: true,
      runId: true,
      fence: true,
      computer: { select: { id: true, homeKey: true, kind: true, providerRef: true } },
    },
  });
  const cleanup = {
    spaceId: run.spaceId,
    userId: run.userId,
    runIds: [input.runId],
    computers: leases.map((lease) => lease.computer),
    leases: leases.map(({ computer: _computer, ...lease }) => lease),
    eventSeqByThread: [{ threadId: run.threadId, eventSeq: input.eventSeq }],
    stoppedHelpers: [],
  };
  const controlRequest = await tx.runControlRequest.create({
    data: {
      spaceId: run.spaceId,
      runId: input.runId,
      actorId: run.userId,
      action: "timeout",
      idempotencyKey: `timeout:${input.runId}`,
      requestHash: `timeout:${input.runId}`,
      result: { runId: input.runId, status: "failed" },
      cleanup,
    },
    select: { id: true },
  });
  return { cleanup, controlRequestId: controlRequest.id };
}
