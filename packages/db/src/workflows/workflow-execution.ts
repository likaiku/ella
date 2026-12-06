import { randomUUID } from "node:crypto";
import type { BackgroundJob, JobPublisher, JobTransaction } from "@ella/adapter-kit";
import {
  workflowExecuteNodeJob,
  workflowExecuteNodeJobKey,
  workflowScheduleJob,
} from "@ella/adapter-kit";
import type { WorkflowNodeExecutionStatus } from "@ella/contracts";
import {
  findSensitivePayloadKey,
  WORKFLOW_EXECUTION_STARTED_KIND,
  WORKFLOW_SCHEDULE_EVENT_KIND,
} from "@ella/contracts";
import type { WorkflowQuota } from "@ella/core";
import {
  ACTIVE_WORKFLOW_EXECUTION_STATUSES,
  assertWorkflowDefinitionWithinQuota,
  assertWorkflowExecutionTransition,
  assertWorkflowNodeExecutionTransition,
  assertWorkflowPayloadWithinQuota,
  assertWorkflowRunConcurrency,
  DEFAULT_WORKFLOW_QUOTA,
  evaluateAuthorization,
  failedBySkippedPredecessorKeys,
  planWorkflowDelayWake,
  readyWorkflowNodeKeys,
  WorkflowExecutionError,
  workflowApprovalActorHasGroup,
  workflowAutomaticRetryOrdinal,
  workflowFailureStopsRun,
  workflowInFlightCount,
  workflowNodeAllowsAutomaticRetry,
  workflowReadyWithinCap,
} from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import { readJsonColumn } from "../database/json-column.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/client.js";
import {
  StoredWorkflowDefinitionSchema,
  WorkflowExecutionEventPayloadSchema,
  WorkflowExecutionInputSchema,
  WorkflowScheduleEventPayloadSchema,
  workflowJson,
} from "./workflow-columns.js";
import {
  attemptStatusWrite,
  executionStatusWrite,
  isPublishedWorkflowVersion,
  lockWorkflowExecution,
  nodeStatusWrite,
  readApprovalRequestDigest,
  readApprovalStatus,
  readExecutionStatus,
  readNodeStatus,
  readWorkflowNodeErrorCode,
  storedApprovalStatus,
  storedApprovalStatusFilter,
  storedExecutionStatus,
  storedExecutionStatusFilter,
  storedNodeStatus,
  workflowApprovalRequestDigest,
  workflowNodeErrorJson,
  workflowNodeTypeIs,
} from "./workflow-row.js";
import { applyWorkflowRunTerminalSettlement } from "./workflow-run-terminal.js";

type WorkflowDb = Pick<
  PrismaClient,
  | "$transaction"
  | "run"
  | "workflowVersion"
  | "workflowExecution"
  | "workflowNodeExecution"
  | "workflowNodeAttempt"
  | "workflowExecutionEvent"
  | "workflowApproval"
  | "message"
>;

type WorkflowTx = Pick<
  Prisma.TransactionClient,
  | "$queryRaw"
  | "workflowVersion"
  | "workflowExecution"
  | "workflowNodeExecution"
  | "workflowNodeAttempt"
  | "workflowExecutionEvent"
  | "workflowApproval"
>;

type Jobs = Pick<JobPublisher, "enqueue" | "enqueueIn">;

const MAX_CONCURRENT_WORKFLOW_NODES = 8;

export type CreateWorkflowExecutionInput = {
  spaceId: string;
  workflowVersionId: string;
  startedByUserId: string;
  input?: unknown;
  /** Ignored; the pinned version row is the digest. */
  definitionDigest?: string;
  /** Business run that started this execution. A repeat returns the same row. */
  sourceRunId?: string;
  /** The Space's resolved limits; defaults keep internal callers bounded too. */
  quota?: WorkflowQuota;
};

/** Links one business run to the published version it started. */
export function businessRunWorkflowIdempotencyKey(
  runId: string,
  workflowVersionId: string,
): string {
  return `business-run:${runId}:${workflowVersionId}`;
}

function versionRowRef(versionId: string) {
  return { table: "workflow_versions", column: "definition", id: versionId };
}

function rejectSecretInput(input: unknown): void {
  const path = input === undefined ? undefined : findSensitivePayloadKey(input);
  if (path) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      `Workflow input cannot contain secret-shaped field ${path}`,
      "workflow.input.secret",
    );
  }
}

function failurePolicyOf(definition: {
  failurePolicy?: "fail_fast" | "continue" | "retry" | "compensate";
}) {
  return definition.failurePolicy;
}

export async function createWorkflowExecution(
  deps: { prisma: WorkflowDb; jobs: Jobs },
  input: CreateWorkflowExecutionInput,
): Promise<{ executionId: string; transitionKey: string; definitionDigest: string }> {
  rejectSecretInput(input.input);
  if (input.input !== undefined) WorkflowExecutionInputSchema.parse(input.input);
  const quota = input.quota ?? DEFAULT_WORKFLOW_QUOTA;
  assertWorkflowPayloadWithinQuota(input.input, quota, "workflow.quota.payload");

  return deps.prisma.$transaction(async (tx) => {
    const version = await tx.workflowVersion.findFirst({
      where: { id: input.workflowVersionId, spaceId: input.spaceId },
      select: {
        id: true,
        workflowDefinitionId: true,
        definitionDigest: true,
        definition: true,
        status: true,
      },
    });
    if (!version) {
      throw new WorkflowExecutionError("NOT_FOUND", "Workflow version was not found");
    }
    if (!isPublishedWorkflowVersion(version.status)) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Workflow version is not published",
        "workflow.version.unpublished",
      );
    }
    const idempotencyKey = input.sourceRunId
      ? businessRunWorkflowIdempotencyKey(input.sourceRunId, version.id)
      : undefined;
    if (idempotencyKey) {
      const existing = await tx.workflowExecution.findFirst({
        where: {
          spaceId: input.spaceId,
          workflowVersionId: version.id,
          idempotencyKey,
        },
        select: { id: true },
      });
      if (existing) {
        return {
          executionId: existing.id,
          transitionKey: "1",
          definitionDigest: version.definitionDigest,
        };
      }
    }
    const definition = readJsonColumn(
      StoredWorkflowDefinitionSchema,
      version.definition,
      versionRowRef(version.id),
      "reject",
    );
    assertWorkflowDefinitionWithinQuota(definition, quota);
    // Starts in this Space serialize on its row, so simultaneous starts cannot both pass the
    // concurrency check and exceed the limit.
    await tx.$queryRaw`SELECT id FROM "spaces" WHERE id = ${input.spaceId} FOR UPDATE`;
    const activeRuns = await tx.workflowExecution.count({
      where: {
        spaceId: input.spaceId,
        status: { in: storedExecutionStatusFilter(ACTIVE_WORKFLOW_EXECUTION_STATUSES) },
      },
    });
    assertWorkflowRunConcurrency(activeRuns, quota);
    const executionId = randomUUID();
    await tx.workflowExecution.create({
      data: {
        id: executionId,
        spaceId: input.spaceId,
        workflowDefinitionId: version.workflowDefinitionId,
        workflowVersionId: version.id,
        status: storedExecutionStatus("queued"),
        startedByUserId: input.startedByUserId,
        ...(input.input !== undefined ? { input: workflowJson(input.input) } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
    });
    await tx.workflowNodeExecution.createMany({
      data: definition.nodes.map((node) => ({
        id: randomUUID(),
        spaceId: input.spaceId,
        workflowExecutionId: executionId,
        nodeKey: node.nodeKey,
        nodeType: node.type,
        status: storedNodeStatus("pending"),
      })),
    });
    const transitionKey = "1";
    await tx.workflowExecutionEvent.create({
      data: {
        id: randomUUID(),
        spaceId: input.spaceId,
        workflowExecutionId: executionId,
        seq: 1,
        eventType: WORKFLOW_EXECUTION_STARTED_KIND,
        payload: {
          transitionKey,
          ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
        },
      },
    });
    await deps.jobs.enqueueIn(
      tx as JobTransaction,
      workflowScheduleJob(executionId, transitionKey),
    );
    return { executionId, transitionKey, definitionDigest: version.definitionDigest };
  });
}

/** The execution a business run started, including after that execution resumes. */
export async function readBusinessRunWorkflowExecution(
  prisma: Pick<WorkflowDb, "workflowExecution">,
  input: { spaceId: string; runId: string; workflowVersionId: string },
) {
  return prisma.workflowExecution.findFirst({
    where: {
      spaceId: input.spaceId,
      workflowVersionId: input.workflowVersionId,
      idempotencyKey: businessRunWorkflowIdempotencyKey(input.runId, input.workflowVersionId),
    },
    select: {
      id: true,
      workflowVersionId: true,
      startedByUserId: true,
      status: true,
    },
  });
}

async function scheduleTransitionSeen(
  tx: WorkflowTx,
  executionId: string,
  spaceId: string,
  transitionKey: string,
): Promise<boolean> {
  const events = await tx.workflowExecutionEvent.findMany({
    where: { workflowExecutionId: executionId, spaceId, eventType: WORKFLOW_SCHEDULE_EVENT_KIND },
    select: { payload: true },
  });
  return events.some((event) => {
    const parsed = WorkflowScheduleEventPayloadSchema.safeParse(event.payload);
    return parsed.success && parsed.data.transitionKey === transitionKey;
  });
}

async function nextEventSeq(tx: WorkflowTx, executionId: string, spaceId: string): Promise<number> {
  const max = await tx.workflowExecutionEvent.aggregate({
    where: { workflowExecutionId: executionId, spaceId },
    _max: { seq: true },
  });
  return (max._max.seq ?? 0) + 1;
}

export async function ensureNodeAttempt(
  tx: WorkflowTx,
  input: {
    spaceId: string;
    nodeExecutionId: string;
    ordinal: number;
    configDigest?: string | null;
  },
): Promise<{ id: string; ordinal: number; startedAt: Date; created: boolean }> {
  const existing = await tx.workflowNodeAttempt.findFirst({
    where: {
      nodeExecutionId: input.nodeExecutionId,
      spaceId: input.spaceId,
      ordinal: input.ordinal,
    },
    select: { id: true, ordinal: true, startedAt: true },
  });
  if (existing) return { ...existing, created: false };
  const created = await tx.workflowNodeAttempt.create({
    data: {
      id: randomUUID(),
      spaceId: input.spaceId,
      nodeExecutionId: input.nodeExecutionId,
      ordinal: input.ordinal,
      ...attemptStatusWrite("running"),
      configDigest: input.configDigest ?? null,
    },
    select: { id: true, ordinal: true, startedAt: true },
  });
  return { ...created, created: true };
}

function parseDefinition(versionId: string, value: unknown) {
  return readJsonColumn(StoredWorkflowDefinitionSchema, value, versionRowRef(versionId), "reject");
}

export async function applyWorkflowSchedule(
  deps: { prisma: WorkflowDb; jobs: Jobs },
  input: { spaceId: string; executionId: string; transitionKey: string },
): Promise<void> {
  await applyWorkflowRunTerminalSettlement(deps, {
    spaceId: input.spaceId,
    executionId: input.executionId,
    transitionKey: input.transitionKey,
  });
  await deps.prisma.$transaction(async (tx) => {
    await lockWorkflowExecution(tx, input);
    if (await scheduleTransitionSeen(tx, input.executionId, input.spaceId, input.transitionKey)) {
      return;
    }
    const execution = await tx.workflowExecution.findFirst({
      where: { id: input.executionId, spaceId: input.spaceId },
      select: {
        id: true,
        spaceId: true,
        status: true,
        startedByUserId: true,
        input: true,
        workflowVersionId: true,
        workflowDefinition: { select: { userId: true } },
        workflowVersion: { select: { definition: true, id: true, definitionDigest: true } },
        nodeExecutions: {
          select: {
            id: true,
            nodeKey: true,
            status: true,
            input: true,
            nextRunAt: true,
            currentOrdinal: true,
            error: true,
          },
        },
        approvals: {
          orderBy: { requestedAt: "asc" },
          select: {
            id: true,
            status: true,
            expiresAt: true,
            nodeExecutionId: true,
            approverGroupId: true,
            approvalObject: true,
            riskLevel: true,
            decidedByUserId: true,
          },
        },
      },
    });
    if (!execution) {
      throw new WorkflowExecutionError("NOT_FOUND", "Workflow execution was not found");
    }
    let executionStatus = readExecutionStatus(execution.status);
    if (
      executionStatus === "succeeded" ||
      executionStatus === "failed" ||
      executionStatus === "cancelled"
    ) {
      return;
    }
    if (executionStatus === "cancelling") {
      if (
        execution.nodeExecutions.some(
          (node) => readNodeStatus(node.status, node.nextRunAt) === "running",
        )
      )
        return;
      const cancelled = assertWorkflowExecutionTransition(executionStatus, "cancelled");
      await tx.workflowExecution.update({
        where: { id_spaceId: { id: execution.id, spaceId: input.spaceId } },
        data: executionStatusWrite(cancelled),
      });
      return;
    }
    const definition = parseDefinition(
      execution.workflowVersion.id,
      execution.workflowVersion.definition,
    );
    if (executionStatus === "queued") {
      executionStatus = assertWorkflowExecutionTransition(executionStatus, "running");
      await tx.workflowExecution.update({
        where: { id_spaceId: { id: execution.id, spaceId: execution.spaceId } },
        data: executionStatusWrite(executionStatus),
      });
    }

    const now = new Date();
    const stateMap = new Map(
      execution.nodeExecutions.map(
        (row) => [row.nodeKey, readNodeStatus(row.status, row.nextRunAt)] as const,
      ),
    );
    for (const row of execution.nodeExecutions) {
      const status = stateMap.get(row.nodeKey);
      if (status !== "running" || !row.nextRunAt) continue;
      const node = definition.nodes.find((candidate) => candidate.nodeKey === row.nodeKey);
      if (!node || !workflowNodeTypeIs(node.type, "delay")) continue;
      const timeoutMs = typeof node.timeoutMs === "number" ? node.timeoutMs : undefined;
      const ordinal = row.currentOrdinal ?? 1;
      let startedAt: Date | null = null;
      if (timeoutMs !== undefined) {
        const attempt = await tx.workflowNodeAttempt.findFirst({
          where: { nodeExecutionId: row.id, spaceId: input.spaceId, ordinal },
          select: { startedAt: true },
        });
        startedAt = attempt?.startedAt ?? null;
      }
      const wake = planWorkflowDelayWake({
        now,
        readyAt: row.nextRunAt,
        startedAt,
        timeoutMs,
      });
      if (wake.action === "wait") continue;
      const finished = assertWorkflowNodeExecutionTransition(status, wake.status);
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: { ...nodeStatusWrite(finished), nextRunAt: null },
      });
      await tx.workflowNodeAttempt.updateMany({
        where: { nodeExecutionId: row.id, spaceId: input.spaceId, ordinal },
        data: attemptStatusWrite(wake.status === "succeeded" ? "succeeded" : "failed"),
      });
      stateMap.set(row.nodeKey, finished);
    }
    const approvalsByNode = new Map(execution.approvals.map((row) => [row.nodeExecutionId, row]));
    for (const node of execution.nodeExecutions) {
      const approval = approvalsByNode.get(node.id);
      if (!approval) continue;
      const approvalStatus = readApprovalStatus(approval.status);
      const nodeStatus = stateMap.get(node.nodeKey);
      if (approvalStatus === "approved" && nodeStatus === "running") {
        const space = await tx.space.findUnique({
          where: { id: execution.spaceId },
          select: { organizationId: true },
        });
        const [reviewer, starter] =
          space && approval.decidedByUserId
            ? await Promise.all(
                [approval.decidedByUserId, execution.startedByUserId].map((userId) =>
                  resolveAuthorizationContext(tx, {
                    userId,
                    workspaceId: execution.spaceId,
                    organizationId: space.organizationId,
                  }),
                ),
              )
            : [null, null];
        const allowed =
          reviewer &&
          starter &&
          reviewer.userId !== execution.startedByUserId &&
          workflowApprovalActorHasGroup(approval.approverGroupId, reviewer.roleIds) &&
          evaluateAuthorization(reviewer, {
            action: "approval:decide",
            resource: {
              type: "workflow",
              id: approval.id,
              organizationId: reviewer.organizationId,
              spaceId: execution.spaceId,
              ownerUserId: execution.startedByUserId,
            },
          }).allowed &&
          evaluateAuthorization(starter, {
            action: "workflow:run",
            resource: {
              type: "workflow",
              id: execution.workflowVersionId,
              organizationId: starter.organizationId,
              spaceId: execution.spaceId,
              ownerUserId: execution.workflowDefinition.userId,
            },
          }).allowed;
        const currentDigest = workflowApprovalRequestDigest(approval, execution, node);
        const storedDigest = readApprovalRequestDigest(approval.id, approval.approvalObject);
        const errorCode = !allowed
          ? "workflow.approval.forbidden"
          : currentDigest !== storedDigest
            ? "workflow.approval.stale"
            : null;
        const outcome = errorCode ? "failed" : "succeeded";
        const finished = assertWorkflowNodeExecutionTransition(nodeStatus, outcome);
        await tx.workflowNodeExecution.update({
          where: { id_spaceId: { id: node.id, spaceId: input.spaceId } },
          data: {
            ...nodeStatusWrite(finished),
            ...(errorCode ? { error: workflowNodeErrorJson(errorCode) } : {}),
          },
        });
        await tx.workflowNodeAttempt.updateMany({
          where: {
            nodeExecutionId: node.id,
            spaceId: input.spaceId,
            ordinal: node.currentOrdinal ?? 1,
          },
          data: attemptStatusWrite(outcome),
        });
        stateMap.set(node.nodeKey, finished);
        continue;
      }
      if (
        approvalStatus !== "pending" ||
        nodeStatus !== "waiting_approval" ||
        !approval.expiresAt ||
        approval.expiresAt > now
      ) {
        continue;
      }
      const expiredWrite = await tx.workflowApproval.updateMany({
        where: {
          id: approval.id,
          spaceId: input.spaceId,
          status: { in: storedApprovalStatusFilter(["pending"]) },
        },
        data: { status: storedApprovalStatus("expired") },
      });
      if (expiredWrite.count === 0) continue;
      const expired = assertWorkflowNodeExecutionTransition("waiting_approval", "failed");
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: node.id, spaceId: input.spaceId } },
        data: {
          ...nodeStatusWrite(expired),
          error: workflowNodeErrorJson("workflow.approval.expired"),
        },
      });
      await tx.workflowNodeAttempt.updateMany({
        where: {
          nodeExecutionId: node.id,
          spaceId: input.spaceId,
          ordinal: node.currentOrdinal ?? 1,
        },
        data: attemptStatusWrite("failed"),
      });
      stateMap.set(node.nodeKey, expired);
    }
    for (const nodeKey of failedBySkippedPredecessorKeys(definition, stateMap)) {
      const row = execution.nodeExecutions.find((candidate) => candidate.nodeKey === nodeKey);
      if (!row) continue;
      const failed = assertWorkflowNodeExecutionTransition("pending", "failed");
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: {
          ...nodeStatusWrite(failed),
          error: workflowNodeErrorJson("workflow.context.skipped"),
        },
      });
      stateMap.set(nodeKey, failed);
    }
    const queuedJobs: BackgroundJob[] = [];
    for (const row of execution.nodeExecutions) {
      if (stateMap.get(row.nodeKey) !== "failed") continue;
      const errorCode = readWorkflowNodeErrorCode(row.id, row.error);
      if (errorCode?.startsWith("workflow.context.") || errorCode?.startsWith("workflow.output.")) {
        continue;
      }
      const node = definition.nodes.find((candidate) => candidate.nodeKey === row.nodeKey);
      if (!node || !workflowNodeAllowsAutomaticRetry(node.type)) continue;
      const ordinal = workflowAutomaticRetryOrdinal({
        maxRetries: node.retry?.maxRetries,
        currentOrdinal: row.currentOrdinal,
      });
      if (ordinal === null) continue;
      const queued = assertWorkflowNodeExecutionTransition("failed", "queued");
      await tx.workflowNodeExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: { ...nodeStatusWrite(queued), error: Prisma.DbNull, nextRunAt: null },
      });
      stateMap.set(row.nodeKey, queued);
      queuedJobs.push(workflowExecuteNodeJob(row.id, ordinal));
    }
    if (workflowFailureStopsRun(failurePolicyOf(definition), stateMap.values())) {
      executionStatus = assertWorkflowExecutionTransition(executionStatus, "failed");
      await tx.workflowExecution.update({
        where: { id_spaceId: { id: execution.id, spaceId: execution.spaceId } },
        data: executionStatusWrite(executionStatus),
      });
      for (const row of execution.nodeExecutions) {
        const status = stateMap.get(row.nodeKey);
        if (
          status !== "pending" &&
          status !== "ready" &&
          status !== "queued" &&
          status !== "running" &&
          status !== "waiting_approval" &&
          status !== "retry_wait"
        ) {
          continue;
        }
        const cancelled = assertWorkflowNodeExecutionTransition(status, "cancelled");
        await tx.workflowNodeExecution.update({
          where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
          data: nodeStatusWrite(cancelled),
        });
        stateMap.set(row.nodeKey, cancelled);
      }
    } else {
      const readyKeys = workflowReadyWithinCap(
        readyWorkflowNodeKeys(definition, stateMap),
        workflowInFlightCount(stateMap.values()),
        MAX_CONCURRENT_WORKFLOW_NODES,
      );
      for (const nodeKey of readyKeys) {
        const row = execution.nodeExecutions.find((candidate) => candidate.nodeKey === nodeKey);
        if (!row) continue;
        const next = assertWorkflowNodeExecutionTransition(
          readNodeStatus(row.status, row.nextRunAt),
          "ready",
        );
        const queued = assertWorkflowNodeExecutionTransition(next, "queued");
        await tx.workflowNodeExecution.update({
          where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
          data: nodeStatusWrite(queued),
        });
        queuedJobs.push(workflowExecuteNodeJob(row.id, 1));
        stateMap.set(nodeKey, queued);
      }
    }

    const endNodes = definition.nodes.filter((node) => workflowNodeTypeIs(node.type, "end"));
    const allEndsDone =
      endNodes.length > 0 && endNodes.every((node) => stateMap.get(node.nodeKey) === "succeeded");
    if (allEndsDone && executionStatus === "running") {
      const finished = assertWorkflowExecutionTransition(executionStatus, "succeeded");
      await tx.workflowExecution.update({
        where: { id_spaceId: { id: execution.id, spaceId: execution.spaceId } },
        data: executionStatusWrite(finished),
      });
      executionStatus = finished;
    }

    const seq = await nextEventSeq(tx, execution.id, input.spaceId);
    await tx.workflowExecutionEvent.create({
      data: {
        id: randomUUID(),
        spaceId: input.spaceId,
        workflowExecutionId: execution.id,
        seq,
        eventType: WORKFLOW_SCHEDULE_EVENT_KIND,
        payload: WorkflowScheduleEventPayloadSchema.parse({ transitionKey: input.transitionKey }),
      },
    });

    for (const job of queuedJobs) {
      if (job.name !== "workflow.execute_node") continue;
      await deps.jobs.enqueueIn(tx as JobTransaction, {
        ...job,
        replaceKey: workflowExecuteNodeJobKey(job.payload.nodeExecutionId, job.payload.ordinal),
      });
    }
  });
}

export async function nextWorkflowScheduleTransitionKey(
  tx: WorkflowTx,
  executionId: string,
  spaceId: string,
): Promise<string> {
  return String(await nextEventSeq(tx, executionId, spaceId));
}

export async function recordWorkflowNodeTerminal(
  deps: { prisma: WorkflowDb; jobs: Jobs },
  input: {
    spaceId: string;
    executionId: string;
    nodeExecutionId: string;
    ordinal: number;
    status: WorkflowNodeExecutionStatus;
    transitionKey?: string;
  },
): Promise<void> {
  await deps.prisma.$transaction(async (tx) => {
    const node = await tx.workflowNodeExecution.findFirst({
      where: { id: input.nodeExecutionId, spaceId: input.spaceId },
      select: { id: true, status: true, nodeKey: true, nextRunAt: true },
    });
    if (!node) throw new WorkflowExecutionError("NOT_FOUND", "Workflow node was not found");
    const next = assertWorkflowNodeExecutionTransition(
      readNodeStatus(node.status, node.nextRunAt),
      input.status,
    );
    await tx.workflowNodeExecution.update({
      where: { id_spaceId: { id: node.id, spaceId: input.spaceId } },
      data: nodeStatusWrite(next),
    });
    await tx.workflowNodeAttempt.updateMany({
      where: { nodeExecutionId: node.id, spaceId: input.spaceId, ordinal: input.ordinal },
      data: attemptStatusWrite(input.status === "succeeded" ? "succeeded" : "failed"),
    });
    if (input.transitionKey) {
      await deps.jobs.enqueueIn(
        tx as JobTransaction,
        workflowScheduleJob(input.executionId, input.transitionKey),
      );
    }
  });
}

export function readWorkflowExecutionEventPayload(executionId: string, value: unknown) {
  return readJsonColumn(
    WorkflowExecutionEventPayloadSchema,
    value,
    {
      table: "workflow_execution_events",
      column: "payload",
      id: executionId,
    },
    "reject",
  );
}
