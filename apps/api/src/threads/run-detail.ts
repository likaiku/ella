import type {
  Actor,
  RunAgentBindingView,
  RunChildrenPage,
  RunChildSummary,
  RunEventsPage,
  RunEventType,
  RunStatus,
  RunView,
} from "@ella/contracts";
import { AgentDependencySnapshotSchema, RunAgentBindingViewSchema } from "@ella/contracts";
import { projectRunView } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  IsolationError,
  mapRunEventRows,
  normalizeRunAgentBindingStatus,
  readJsonColumn,
  readRunDetailChildren,
  readRunDetailEvents,
} from "@ella/db";

const RUN_EVENT_TYPES = [
  "run.phase.changed",
  "run.retry.scheduled",
  "run.failed",
  "run.cancelled",
  "run.paused",
  "run.resumed",
] as const satisfies readonly RunEventType[];

async function readSpaceRun(prisma: PrismaClient, actor: Actor, runId: string) {
  const run = await prisma.run.findFirst({
    where: {
      id: runId,
      spaceId: actor.spaceId,
      bot: { spaceId: actor.spaceId },
      thread: { spaceId: actor.spaceId },
    },
    select: {
      id: true,
      botId: true,
      threadId: true,
      status: true,
      wakeAt: true,
      delegatedFromRunId: true,
    },
  });
  if (!run) throw new IsolationError();
  return run;
}

export async function getSpaceRunDetail(
  prisma: PrismaClient,
  actor: Actor,
  runId: string,
): Promise<RunView> {
  const run = await readSpaceRun(prisma, actor, runId);
  const [rows, children] = await Promise.all([
    prisma.event.findMany({
      where: {
        spaceId: actor.spaceId,
        threadId: run.threadId,
        runId,
        type: { in: [...RUN_EVENT_TYPES] },
      },
      distinct: ["type"],
      orderBy: { seq: "desc" },
    }),
    prisma.run.findMany({
      where: { spaceId: actor.spaceId, delegatedFromRunId: runId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, threadId: true, status: true, createdAt: true, completedAt: true },
    }),
  ]);
  const childSummaries: RunChildSummary[] = children.map((child) => ({
    id: child.id,
    threadId: child.threadId,
    status: child.status as RunStatus,
    createdAt: child.createdAt.toISOString(),
    completedAt: child.completedAt?.toISOString() ?? null,
  }));
  return projectRunView(
    { id: run.id, status: run.status as RunStatus, wakeAt: run.wakeAt },
    mapRunEventRows(rows, run.delegatedFromRunId ?? undefined),
    childSummaries,
  );
}

export async function getSpaceRunEvents(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; cursor?: number; limit?: number },
): Promise<RunEventsPage> {
  const run = await readSpaceRun(prisma, actor, input.runId);
  return readRunDetailEvents(prisma, {
    spaceId: actor.spaceId,
    threadId: run.threadId,
    runId: input.runId,
    cursor: input.cursor,
    limit: input.limit,
  });
}

export async function getSpaceRunChildren(
  prisma: PrismaClient,
  actor: Actor,
  input: { runId: string; cursor?: { id: string; createdAt: string }; limit?: number },
): Promise<RunChildrenPage> {
  const run = await readSpaceRun(prisma, actor, input.runId);
  return readRunDetailChildren(prisma, {
    spaceId: actor.spaceId,
    threadId: run.threadId,
    runId: input.runId,
    cursor: input.cursor,
    limit: input.limit,
  });
}

export async function getSpaceRunAgentBinding(
  prisma: PrismaClient,
  actor: Actor,
  runId: string,
): Promise<RunAgentBindingView> {
  const run = await prisma.run.findFirst({
    where: {
      id: runId,
      spaceId: actor.spaceId,
      bot: { spaceId: actor.spaceId },
      thread: { spaceId: actor.spaceId },
    },
    select: {
      id: true,
      botId: true,
      status: true,
      agentRevisionId: true,
      agentRevisionNumber: true,
      agentConfigDigest: true,
      agentConfigSchemaVersion: true,
      agentBindingStatus: true,
      agentBoundAt: true,
      agentCompiledDigest: true,
      agentDependencySnapshot: true,
      attempts: {
        orderBy: [{ startedAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          fence: true,
          status: true,
          agentRevisionId: true,
          agentCompiledDigest: true,
          dependencyResolutionDigest: true,
          startedAt: true,
          finishedAt: true,
        },
      },
    },
  });
  if (!run) throw new IsolationError();
  const dependencySnapshot =
    run.agentDependencySnapshot === null
      ? null
      : readJsonColumn(
          AgentDependencySnapshotSchema,
          run.agentDependencySnapshot,
          { table: "runs", column: "agentDependencySnapshot", id: run.id },
          { fallback: [] },
        );
  return RunAgentBindingViewSchema.parse({
    runId: run.id,
    botId: run.botId,
    status: run.status as RunStatus,
    bindingStatus: normalizeRunAgentBindingStatus(run.agentBindingStatus),
    agentRevisionId: run.agentRevisionId,
    agentRevisionNumber: run.agentRevisionNumber,
    agentConfigDigest: run.agentConfigDigest,
    agentConfigSchemaVersion: run.agentConfigSchemaVersion,
    agentBoundAt: run.agentBoundAt?.toISOString() ?? null,
    agentCompiledDigest: run.agentCompiledDigest,
    dependencySnapshot,
    attempts: run.attempts.map((attempt) => ({
      id: attempt.id,
      fence: attempt.fence,
      status: attempt.status,
      agentRevisionId: attempt.agentRevisionId,
      agentCompiledDigest: attempt.agentCompiledDigest,
      dependencyResolutionDigest: attempt.dependencyResolutionDigest,
      startedAt: attempt.startedAt.toISOString(),
      finishedAt: attempt.finishedAt?.toISOString() ?? null,
    })),
  });
}
