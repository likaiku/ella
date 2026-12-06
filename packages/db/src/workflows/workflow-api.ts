import type { JobPublisher, JobTransaction } from "@ella/adapter-kit";
import { workflowExecuteNodeJob } from "@ella/adapter-kit";
import type { AuthorizationPermissionKey, AuthorizationSubject } from "@ella/contracts";
import {
  parseWorkflowDefinition,
  readStoredWorkflowApprovalRisk,
  validateWorkflowDefinition,
  WorkflowDefinitionValidationError,
} from "@ella/contracts";
import type { WorkflowQuota } from "@ella/core";
import {
  ACTIVE_RUN_STATUSES,
  assertWorkflowDefinitionWithinQuota,
  assertWorkflowExecutionTransition,
  assertWorkflowNodeExecutionTransition,
  DEFAULT_WORKFLOW_QUOTA,
  evaluateAuthorization,
  validateWorkflowIoReferences,
  validateWorkflowNodeExpressions,
  WORKFLOW_AGENT_RUN_TRIGGER,
  WORKFLOW_TOOL_RUN_TRIGGER,
  WorkflowExecutionError,
  workflowApprovalActorHasGroup,
} from "@ella/core";
import { workflowDefinitionDigest } from "@ella/core/node/workflow-definition";
import { ZodError } from "zod";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/client.js";
import { resumeWorkflowApproval, workflowApproverRoleIds } from "./workflow-approval.js";
import { workflowJson } from "./workflow-columns.js";
import { createWorkflowExecution } from "./workflow-execution.js";
import {
  attemptStatusWrite,
  executionStatusWrite,
  lockWorkflowExecution,
  nodeStatusWrite,
  readApprovalRequestDigest,
  readExecutionStatus,
  readNodeStatus,
  readWorkflowNodeErrorCode,
  storedApprovalStatus,
  storedApprovalStatusFilter,
  storedNodeStatusFilter,
  workflowNodeRunNonce,
} from "./workflow-row.js";

type WorkflowApiDb = Pick<
  PrismaClient,
  | "$transaction"
  | "workflowDefinition"
  | "workflowVersion"
  | "workflowExecution"
  | "workflowNodeExecution"
  | "workflowApproval"
>;

export function assertWorkflowAllowed(
  subject: AuthorizationSubject | null,
  action: Extract<
    AuthorizationPermissionKey,
    "workflow:manage" | "workflow:run" | "approval:decide"
  >,
  resource: { id: string; organizationId: string; spaceId: string; ownerUserId: string },
): void {
  if (!subject) {
    throw new WorkflowExecutionError(
      "FORBIDDEN",
      "Workflow access was denied",
      "workflow.forbidden",
    );
  }
  const decision = evaluateAuthorization(subject, {
    action,
    resource: { type: "workflow", ...resource },
  });
  if (!decision.allowed) {
    throw new WorkflowExecutionError(
      "FORBIDDEN",
      "Workflow access was denied",
      "workflow.forbidden",
    );
  }
}

export async function listWorkflowDefinitions(prisma: WorkflowApiDb, spaceId: string) {
  const rows = await prisma.workflowDefinition.findMany({
    where: { spaceId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      userId: true,
      versions: {
        orderBy: { versionNumber: "desc" },
        take: 1,
        select: { versionNumber: true, status: true, definitionDigest: true },
      },
    },
  });
  return rows.flatMap((row) => {
    const latest = row.versions[0];
    if (!latest) return [];
    return [
      {
        id: row.id,
        name: row.name,
        createdByUserId: row.userId,
        latestRevision: latest.versionNumber,
        latestStatus: latest.status,
        digest: latest.definitionDigest,
      },
    ];
  });
}

export async function listWorkflowExecutions(prisma: WorkflowApiDb, spaceId: string) {
  const rows = await prisma.workflowExecution.findMany({
    where: { spaceId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      workflowDefinitionId: true,
      status: true,
      startedByUserId: true,
      startedAt: true,
      finishedAt: true,
      workflowDefinition: { select: { name: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    workflowDefinitionId: row.workflowDefinitionId,
    workflowName: row.workflowDefinition.name,
    status: readExecutionStatus(row.status),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    startedByUserId: row.startedByUserId,
  }));
}

export async function createWorkflowDraft(
  prisma: WorkflowApiDb,
  input: {
    spaceId: string;
    userId: string;
    name: string;
    definition: unknown;
    quota?: WorkflowQuota;
  },
) {
  const draft = parseDraft(input.definition);
  assertWorkflowDefinitionWithinQuota(draft.parsed, input.quota ?? DEFAULT_WORKFLOW_QUOTA);
  return prisma.$transaction(async (tx) => {
    const definition = await tx.workflowDefinition.create({
      data: {
        spaceId: input.spaceId,
        userId: input.userId,
        name: input.name,
        draftDefinition: workflowJson(draft.parsed),
        draftDigest: draft.digest,
      },
      select: { id: true },
    });
    const version = await tx.workflowVersion.create({
      data: {
        spaceId: input.spaceId,
        workflowDefinitionId: definition.id,
        versionNumber: 1,
        schemaVersion: draft.parsed.schemaVersion,
        status: "draft",
        definitionDigest: draft.digest,
        definition: workflowJson(draft.parsed),
        createdByUserId: input.userId,
      },
      select: { id: true, versionNumber: true },
    });
    return {
      id: definition.id,
      versionId: version.id,
      revision: version.versionNumber,
      digest: draft.digest,
      status: "draft" as const,
    };
  });
}

export function validateWorkflowDraft(definition: unknown) {
  const report = validateWorkflowDefinition(definition);
  const parsedDefinition = report.status === "ok" ? parseWorkflowDefinition(definition) : undefined;
  const expressionIssues = parsedDefinition
    ? validateWorkflowNodeExpressions(parsedDefinition)
    : [];
  const ioIssues = parsedDefinition ? validateWorkflowIoReferences(parsedDefinition) : [];
  const issues = [...report.issues, ...expressionIssues, ...ioIssues];
  if (issues.length === 0) return { ok: true as const };
  return {
    ok: false as const,
    blocked: issues.map((issue) => ({ code: issue.code, message: issue.message })),
  };
}

export async function publishWorkflowDraft(
  prisma: WorkflowApiDb,
  input: { spaceId: string; definitionId: string; quota?: WorkflowQuota },
) {
  const version = await prisma.workflowVersion.findFirst({
    where: { spaceId: input.spaceId, workflowDefinitionId: input.definitionId },
    orderBy: { versionNumber: "desc" },
  });
  if (!version) throw new WorkflowExecutionError("NOT_FOUND", "Workflow definition was not found");
  if (version.status !== "draft") {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Only a draft workflow version can be published",
      "workflow.version.immutable",
    );
  }
  const { parsed } = parseDraft(version.definition, { requireExpressions: true });
  assertWorkflowDefinitionWithinQuota(parsed, input.quota ?? DEFAULT_WORKFLOW_QUOTA);
  const updated = await prisma.workflowVersion.updateMany({
    where: {
      id: version.id,
      spaceId: input.spaceId,
      status: "draft",
      definitionDigest: version.definitionDigest,
    },
    data: { status: "published", publishedAt: new Date() },
  });
  if (updated.count === 0) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "The workflow draft changed before it could be published",
      "workflow.version.changed",
    );
  }
  return { versionId: version.id, digest: version.definitionDigest, status: "published" as const };
}

export async function readWorkflowExecution(
  prisma: Pick<WorkflowApiDb, "workflowExecution">,
  input: { spaceId: string; executionId: string },
) {
  const row = await prisma.workflowExecution.findFirst({
    where: { id: input.executionId, spaceId: input.spaceId },
    select: {
      id: true,
      workflowVersionId: true,
      status: true,
      startedByUserId: true,
      workflowVersion: { select: { definitionDigest: true } },
    },
  });
  if (!row) throw new WorkflowExecutionError("NOT_FOUND", "Workflow execution was not found");
  return {
    id: row.id,
    workflowVersionId: row.workflowVersionId,
    status: readExecutionStatus(row.status),
    definitionDigest: row.workflowVersion.definitionDigest,
    startedByUserId: row.startedByUserId,
  };
}

export async function cancelWorkflowExecution<T>(
  prisma: WorkflowApiDb,
  input: { spaceId: string; executionId: string },
  cancelRun: (tx: Prisma.TransactionClient, runId: string) => Promise<T>,
) {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockWorkflowExecution(tx, input);
      const row = await readWorkflowExecution(tx, input);
      const cancellations: T[] = [];
      if (row.status === "cancelling") {
        return { execution: row, cancellations };
      }
      const previouslyCancelled = row.status === "cancelled";
      const nodes = await tx.workflowNodeExecution.findMany({
        where: {
          workflowExecutionId: row.id,
          spaceId: input.spaceId,
          status: {
            in: storedNodeStatusFilter(
              previouslyCancelled
                ? ["cancelled"]
                : [
                    "pending",
                    "ready",
                    "queued",
                    "running",
                    "waiting_approval",
                    "retry_wait",
                    "failed",
                    "blocked",
                  ],
            ),
          },
        },
        select: { id: true, status: true, nextRunAt: true, currentOrdinal: true },
      });
      const nodesWithAttempts = nodes.filter(
        (node) => previouslyCancelled || readNodeStatus(node.status, node.nextRunAt) === "running",
      );
      const linkedRuns = await tx.run.findMany({
        where: {
          spaceId: input.spaceId,
          userId: row.startedByUserId,
          trigger: { in: [WORKFLOW_AGENT_RUN_TRIGGER, WORKFLOW_TOOL_RUN_TRIGGER] },
          clientNonce: {
            in: nodesWithAttempts.map((node) =>
              workflowNodeRunNonce(node.id, node.currentOrdinal ?? 1),
            ),
          },
        },
        select: { id: true, clientNonce: true, status: true },
        orderBy: { id: "asc" },
      });
      const next = assertWorkflowExecutionTransition(
        row.status,
        !previouslyCancelled && linkedRuns.length ? "cancelling" : "cancelled",
      );
      for (const run of linkedRuns) {
        if (ACTIVE_RUN_STATUSES.some((status) => status === run.status)) {
          cancellations.push(await cancelRun(tx, run.id));
        }
      }
      // Older workflow cancellations could leave linked Runs active after the execution closed.
      if (previouslyCancelled) return { execution: row, cancellations };
      await tx.workflowExecution.update({
        where: { id_spaceId: { id: row.id, spaceId: input.spaceId } },
        data: executionStatusWrite(next),
      });
      const linkedNonces = new Set(linkedRuns.map((run) => run.clientNonce));
      const nodeIds = nodes
        .filter(
          (node) => !linkedNonces.has(workflowNodeRunNonce(node.id, node.currentOrdinal ?? 1)),
        )
        .map((node) => node.id);
      await tx.workflowNodeExecution.updateMany({
        where: { id: { in: nodeIds }, spaceId: input.spaceId },
        data: { ...nodeStatusWrite("cancelled"), nextRunAt: null },
      });
      await tx.workflowNodeAttempt.updateMany({
        where: { nodeExecutionId: { in: nodeIds }, spaceId: input.spaceId, finishedAt: null },
        data: attemptStatusWrite("failed"),
      });
      await tx.workflowApproval.updateMany({
        where: {
          workflowExecutionId: row.id,
          spaceId: input.spaceId,
          status: { in: storedApprovalStatusFilter(["pending"]) },
        },
        data: { status: storedApprovalStatus("cancelled") },
      });
      return { execution: { ...row, status: next }, cancellations };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
}

export async function startWorkflow(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueue" | "enqueueIn"> },
  input: {
    spaceId: string;
    userId: string;
    versionId: string;
    input?: unknown;
    sourceRunId?: string;
    quota?: WorkflowQuota;
  },
) {
  const version = await deps.prisma.workflowVersion.findFirst({
    where: { id: input.versionId, spaceId: input.spaceId },
    select: { id: true },
  });
  if (!version) {
    throw new WorkflowExecutionError("NOT_FOUND", "Published workflow version was not found");
  }
  let created: Awaited<ReturnType<typeof createWorkflowExecution>>;
  try {
    created = await createWorkflowExecution(deps, {
      spaceId: input.spaceId,
      workflowVersionId: version.id,
      startedByUserId: input.userId,
      input: input.input,
      ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
      ...(input.quota ? { quota: input.quota } : {}),
    });
  } catch (error) {
    if (error instanceof ZodError) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow input was rejected",
        "workflow.input.invalid",
      );
    }
    throw error;
  }
  return readWorkflowExecution(deps.prisma, {
    spaceId: input.spaceId,
    executionId: created.executionId,
  });
}

export async function listPendingWorkflowApprovals(
  prisma: WorkflowApiDb &
    Pick<
      PrismaClient,
      | "space"
      | "member"
      | "spaceMember"
      | "authorizationRole"
      | "authorizationMemberDepartment"
      | "authorizationPolicyState"
    >,
  spaceId: string,
  actorUserId: string,
) {
  const rows = await prisma.workflowApproval.findMany({
    where: { spaceId, status: { in: storedApprovalStatusFilter(["pending"]) } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      workflowExecutionId: true,
      summary: true,
      approverGroupId: true,
      approvalObject: true,
      riskLevel: true,
      decisionNote: true,
      workflowExecution: { select: { startedByUserId: true } },
    },
  });
  const roleIds = rows.some((row) => row.approverGroupId != null)
    ? await workflowApproverRoleIds(prisma, { spaceId, userId: actorUserId })
    : null;
  return rows
    .filter((row) => workflowApprovalActorHasGroup(row.approverGroupId, roleIds))
    .map((row) => ({
      id: row.id,
      executionId: row.workflowExecutionId,
      summary: row.summary ?? "",
      requestDigest: readApprovalRequestDigest(row.id, row.approvalObject) ?? "",
      riskLevel: readStoredWorkflowApprovalRisk(row.riskLevel),
      decisionNote: row.decisionNote,
      startedByUserId: row.workflowExecution.startedByUserId,
    }));
}

export async function decideWorkflowApproval(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueueIn"> },
  input: {
    spaceId: string;
    actorUserId: string;
    approvalId: string;
    decision: "approve" | "reject";
    presentedDigest: string;
    comment?: string;
  },
) {
  const decided = await resumeWorkflowApproval(deps, {
    spaceId: input.spaceId,
    approvalId: input.approvalId,
    actorUserId: input.actorUserId,
    presentedDigest: input.presentedDigest,
    decision: input.decision,
    ...(input.comment !== undefined ? { comment: input.comment } : {}),
  });
  return {
    status: input.decision === "approve" ? ("approved" as const) : ("rejected" as const),
    decisionNote: decided.decisionNote,
  };
}

function parseDraft(definition: unknown, options: { requireExpressions?: boolean } = {}) {
  let parsed: ReturnType<typeof parseWorkflowDefinition>;
  try {
    parsed = parseWorkflowDefinition(definition);
  } catch (error) {
    if (error instanceof WorkflowDefinitionValidationError) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        error.issues.map((issue) => issue.message).join("; "),
        "workflow.definition.invalid",
      );
    }
    throw error;
  }
  const validation = validateWorkflowDefinition(parsed);
  const issues = [
    ...validation.issues,
    ...(validation.status === "ok" && options.requireExpressions
      ? validateWorkflowNodeExpressions(parsed)
      : []),
    ...(validation.status === "ok" && options.requireExpressions
      ? validateWorkflowIoReferences(parsed)
      : []),
  ];
  if (issues.length > 0) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      issues.map((issue) => issue.message).join("; "),
      "workflow.definition.invalid",
    );
  }
  return { parsed, digest: workflowDefinitionDigest(parsed) };
}

export async function readWorkflowDefinition(
  prisma: WorkflowApiDb,
  input: { spaceId: string; definitionId: string },
) {
  const row = await prisma.workflowDefinition.findFirst({
    where: { id: input.definitionId, spaceId: input.spaceId },
    select: {
      id: true,
      name: true,
      userId: true,
      versions: {
        orderBy: { versionNumber: "desc" },
        take: 1,
        select: { versionNumber: true, status: true, definitionDigest: true, definition: true },
      },
    },
  });
  const latest = row?.versions[0];
  if (!row || !latest) {
    throw new WorkflowExecutionError("NOT_FOUND", "Workflow definition was not found");
  }
  return {
    id: row.id,
    name: row.name,
    createdByUserId: row.userId,
    latestRevision: latest.versionNumber,
    latestStatus: latest.status,
    digest: latest.definitionDigest,
    definition: latest.definition,
  };
}

export async function updateWorkflowDraft(
  prisma: WorkflowApiDb,
  input: {
    spaceId: string;
    definitionId: string;
    name?: string;
    definition?: unknown;
    quota?: WorkflowQuota;
  },
) {
  if (input.name === undefined && input.definition === undefined) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow draft has nothing to update",
      "workflow.definition.empty",
    );
  }
  return prisma.$transaction(async (tx) => {
    const version = await tx.workflowVersion.findFirst({
      where: {
        spaceId: input.spaceId,
        workflowDefinitionId: input.definitionId,
        status: "draft",
      },
      orderBy: { versionNumber: "desc" },
    });
    if (!version) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Only a draft workflow version can be updated",
        "workflow.version.immutable",
      );
    }
    let digest = version.definitionDigest;
    if (input.definition !== undefined) {
      const draft = parseDraft(input.definition);
      assertWorkflowDefinitionWithinQuota(draft.parsed, input.quota ?? DEFAULT_WORKFLOW_QUOTA);
      digest = draft.digest;
      const body = workflowJson(draft.parsed);
      await tx.workflowVersion.update({
        where: { id_spaceId: { id: version.id, spaceId: input.spaceId } },
        data: { definition: body, definitionDigest: digest },
      });
      await tx.workflowDefinition.update({
        where: { id_spaceId: { id: input.definitionId, spaceId: input.spaceId } },
        data: {
          draftDefinition: body,
          draftDigest: digest,
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
    } else if (input.name !== undefined) {
      await tx.workflowDefinition.update({
        where: { id_spaceId: { id: input.definitionId, spaceId: input.spaceId } },
        data: { name: input.name },
      });
    }
    return {
      versionId: version.id,
      revision: version.versionNumber,
      digest,
      status: "draft" as const,
    };
  });
}

export async function listWorkflowNodeExecutions(
  prisma: WorkflowApiDb,
  input: { spaceId: string; executionId: string },
) {
  const execution = await readWorkflowExecution(prisma, input);
  const nodes = await prisma.workflowNodeExecution.findMany({
    where: { workflowExecutionId: execution.id, spaceId: input.spaceId },
    orderBy: { createdAt: "asc" },
    select: { id: true, nodeKey: true, status: true, error: true, nextRunAt: true },
  });
  return nodes.map((node) => ({
    id: node.id,
    nodeKey: node.nodeKey,
    status: readNodeStatus(node.status, node.nextRunAt),
    errorCode: readWorkflowNodeErrorCode(node.id, node.error),
  }));
}

export async function retryWorkflowNode(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueueIn"> },
  input: { spaceId: string; executionId: string; nodeExecutionId: string },
) {
  return deps.prisma.$transaction(async (tx) => {
    await lockWorkflowExecution(tx, input);
    const node = await tx.workflowNodeExecution.findFirst({
      where: {
        id: input.nodeExecutionId,
        spaceId: input.spaceId,
        workflowExecutionId: input.executionId,
      },
      select: {
        id: true,
        status: true,
        nextRunAt: true,
        workflowExecution: { select: { status: true } },
      },
    });
    if (!node) throw new WorkflowExecutionError("NOT_FOUND", "Workflow node was not found");
    const executionStatus = readExecutionStatus(node.workflowExecution.status);
    if (executionStatus === "cancelling") {
      throw new WorkflowExecutionError("CONFLICT", "Workflow execution is cancelling");
    }
    if (
      executionStatus === "succeeded" ||
      executionStatus === "failed" ||
      executionStatus === "cancelled"
    ) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Workflow execution already finished",
        "workflow.execution.terminal",
      );
    }
    const next = assertWorkflowNodeExecutionTransition(
      readNodeStatus(node.status, node.nextRunAt),
      "queued",
    );
    const latest = await tx.workflowNodeAttempt.findFirst({
      where: { nodeExecutionId: node.id, spaceId: input.spaceId },
      orderBy: { ordinal: "desc" },
      select: { ordinal: true },
    });
    const ordinal = (latest?.ordinal ?? 0) + 1;
    await tx.workflowNodeExecution.update({
      where: { id_spaceId: { id: node.id, spaceId: input.spaceId } },
      data: { ...nodeStatusWrite(next), error: Prisma.DbNull },
    });
    await deps.jobs.enqueueIn(tx as JobTransaction, workflowExecuteNodeJob(node.id, ordinal));
    return { nodeExecutionId: node.id, ordinal, status: "queued" as const };
  });
}
