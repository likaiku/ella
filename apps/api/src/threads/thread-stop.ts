import type { JobPublisher, SandboxProvider } from "@ella/adapter-kit";
import { finishRunCancellation, storedRunCancellationCleanup } from "@ella/adapters";
import type { Actor, MessageBlock } from "@ella/contracts";
import { ACTIVE_RUN_STATUSES, BACKGROUND_HELPER_TRIGGER, parseMessagingCommand } from "@ella/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@ella/db";
import {
  appendEventInTransaction,
  cancelRunsInTransaction,
  conversationRunsWhere,
  createThreadMessageInTransaction,
  lockRunBots,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  transientRunEventsWhere,
} from "@ella/db";
import type { ThreadTarget } from "./thread-target.js";

/** A bare "stop" or "stop now" with nothing attached: the owner's Stop, sent as text. */
export function isStopMessage(input: { text?: string; artifactIds?: string[] }) {
  return !input.artifactIds?.length && parseMessagingCommand(input.text ?? "") === "stop";
}

export const STOPPED_BY_MESSAGE_NOTE = "Stopped. Anything already done stays done.";

export function stoppedRoutineNote(routineName: string) {
  return `Stopped the routine "${routineName}".`;
}

export async function stopThreadRuns(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    events: ThreadEvents;
    jobs: Pick<JobPublisher, "enqueue">;
  },
  actor: Actor,
  target: ThreadTarget,
  /** Stop only the background helper behind this card in the chat. */
  helperMessageId?: string,
) {
  const stop = await deps.prisma.$transaction(
    cancelThreadRuns(actor, target, undefined, helperMessageId),
    THREAD_LOCK_TRANSACTION_OPTIONS,
  );
  await finishThreadStop(deps, actor, stop);
}

/**
 * Stop's database half, run in the caller's transaction: cancels the thread's active runs, and
 * the background helpers it started, and clears its pending steering under the thread lock.
 * `note` says so in the chat when anything was cancelled. `helperMessageId` stops only the
 * helper behind that card. Call finishThreadStop after commit.
 */
export function cancelThreadRuns(
  actor: Pick<Actor, "spaceId" | "userId">,
  target:
    | { kind: "bot"; botId: string; threadId: string }
    | { kind: "group"; memberBotIds: string[]; threadId: string }
    | { kind: "external"; threadId: string },
  note?: { botId: string },
  helperMessageId?: string,
) {
  // Background helpers this chat started work in threads of their own.
  const helpers = {
    trigger: BACKGROUND_HELPER_TRIGGER,
    sourceMessage: { threadId: target.threadId },
  };
  return async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
    const candidates = await tx.run.findMany({
      where: {
        status: { in: [...ACTIVE_RUN_STATUSES] },
        ...(helperMessageId
          ? { ...helpers, sourceMessageId: helperMessageId }
          : conversationRunsWhere(target.threadId)),
      },
      select: {
        id: true,
        taskId: true,
        botId: true,
        userId: true,
        spaceId: true,
        threadId: true,
        trigger: true,
        sourceMessageId: true,
        routineId: true,
        routine: { select: { name: true } },
      },
    });
    await lockRunBots(tx, {
      spaceId: actor.spaceId,
      botIds: candidates.map((candidate) => candidate.botId),
    });
    for (const runId of candidates.map((candidate) => candidate.id).sort()) {
      await tx.$queryRaw`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`;
    }
    const cancelled = await cancelRunsInTransaction(tx, candidates, new Date());
    const ids = cancelled.map((run) => run.id);
    if (!helperMessageId) {
      await tx.steeringMessage.deleteMany({
        where: {
          ...(target.kind === "external"
            ? {}
            : { botId: { in: target.kind === "bot" ? [target.botId] : target.memberBotIds } }),
          message: { threadId: target.threadId },
        },
      });
    }
    // Snapshot teardown coordinates before commit. Once cancellation becomes
    // visible, a worker can release its lease immediately; a later lookup would
    // then miss the sandbox work this request must stop.
    const leases = ids.length
      ? await tx.computerExecutionLease.findMany({
          where: { runId: { in: ids } },
          select: { computerId: true, botId: true, runId: true, fence: true },
        })
      : [];
    const computers = leases.length
      ? await tx.computer.findMany({
          where: { id: { in: [...new Set(leases.map((lease) => lease.computerId))] } },
          select: { id: true, homeKey: true, kind: true, providerRef: true },
        })
      : [];
    // One terminal event per cancelled run, in the same commit as the status
    // flip and the progress purge below. Other clients learn the run ended, and
    // the fresh seq keeps max(seq) above every deleted progress row so a client
    // whose cursor pointed at one never discards later refreshes as stale.
    // Not for a helper in a thread of its own: in the chat it would read as the bot stopping,
    // and the helper's card update tells the chat instead.
    let eventSeq: number | null = null;
    for (const run of cancelled) {
      if (run.threadId !== target.threadId) continue;
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: target.threadId,
        botId: run.botId,
        type: "run.cancelled",
        runId: run.id,
        payloadVersion: 1,
        payload: { reasonCode: "user_stop", requestedBy: "user" },
        actorType: "user",
        actorId: actor.userId,
        traceId: run.id,
      });
      eventSeq = event.seq;
    }
    const named = (run: (typeof cancelled)[number]) =>
      run.trigger === "routine" && run.routine && run.routineId ? run.routine.name : undefined;
    const routineNotes = [
      ...new Map(
        cancelled.flatMap((run) => {
          const name = named(run);
          return name
            ? [[run.routineId, { botId: run.botId, text: stoppedRoutineNote(name) }] as const]
            : [];
        }),
      ).values(),
    ];
    const notes = [
      ...routineNotes,
      ...(note && cancelled.some((run) => !named(run))
        ? [{ botId: note.botId, text: STOPPED_BY_MESSAGE_NOTE }]
        : []),
    ];
    for (const { botId, text } of notes) {
      const blocks: MessageBlock[] = [{ kind: "meta", text }];
      const message = await createThreadMessageInTransaction(tx, {
        threadId: target.threadId,
        role: "system",
        blocks,
        botId,
      });
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: target.threadId,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "system", blocks },
      });
      eventSeq = event.seq;
    }
    if (ids.length) {
      await tx.event.deleteMany({
        where: {
          ...transientRunEventsWhere(),
          runId: { in: ids },
        },
      });
    }
    const eventSeqByThread =
      eventSeq === null ? new Map<string, number>() : new Map([[target.threadId, eventSeq]]);
    const cleanupForRun = (runId: string) => {
      const runLeases = leases.filter((lease) => lease.runId === runId);
      const computerIds = new Set(runLeases.map((lease) => lease.computerId));
      return {
        runIds: [runId],
        computers: computers.filter((computer) => computerIds.has(computer.id)),
        leases: runLeases,
        eventSeqByThread,
        stoppedHelpers: cancelled.filter(
          (run) => run.id === runId && run.trigger === BACKGROUND_HELPER_TRIGGER,
        ),
      };
    };
    const controlRequests: Array<{
      controlRequestId: string;
      cleanup: ReturnType<typeof cleanupForRun>;
    }> = [];
    for (const run of cancelled) {
      const idempotencyKey = `thread-stop:${run.id}`;
      const cleanup = cleanupForRun(run.id);
      const request = await tx.runControlRequest.create({
        data: {
          spaceId: actor.spaceId,
          runId: run.id,
          actorId: actor.userId,
          action: "cancel",
          idempotencyKey,
          requestHash: idempotencyKey,
          result: { runId: run.id, status: "cancelled" },
          cleanup: storedRunCancellationCleanup(actor, cleanup),
        },
        select: { id: true },
      });
      controlRequests.push({ controlRequestId: request.id, cleanup });
    }
    return {
      runIds: ids,
      computers,
      leases,
      eventSeq,
      stoppedHelpers: cancelled.filter((run) => run.trigger === BACKGROUND_HELPER_TRIGGER),
      controlRequests,
    };
  };
}

/** Stop's after-commit half: wakes subscribers, settles stopped helpers' cards, and tears down the cancelled runs' computer work. */
export async function finishThreadStop(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
    jobs: Pick<JobPublisher, "enqueue">;
  },
  actor: Pick<Actor, "spaceId" | "userId">,
  { controlRequests }: Awaited<ReturnType<ReturnType<typeof cancelThreadRuns>>>,
) {
  const results = await Promise.allSettled(
    controlRequests.map(({ controlRequestId, cleanup }) =>
      finishRunCancellation(deps, actor, cleanup, controlRequestId),
    ),
  );
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}
