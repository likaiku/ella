import { randomUUID } from "node:crypto";
import type { JobPublisher, JobTransaction } from "@ella/adapter-kit";
import { workflowScheduleJob } from "@ella/adapter-kit";
import {
  readStoredWorkflowApprovalRisk,
  WORKFLOW_APPROVAL_DECIDED_KIND,
  WorkflowApprovalDecidedPayloadSchema,
  workflowApprovalComment,
} from "@ella/contracts";
import { planWorkflowApprovalResume, WorkflowExecutionError } from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { nextWorkflowScheduleTransitionKey } from "./workflow-execution.js";
import {
  attemptStatusWrite,
  nodeStatusWrite,
  readApprovalRequestDigest,
  readApprovalStatus,
  readExecutionStatus,
  readNodeStatus,
  storedApprovalStatus,
  storedApprovalStatusFilter,
  workflowApprovalRequestDigest,
} from "./workflow-row.js";

type ApprovalActorDb = Pick<
  PrismaClient,
  | "space"
  | "member"
  | "spaceMember"
  | "authorizationRole"
  | "authorizationMemberDepartment"
  | "authorizationPolicyState"
>;

type ApprovalDb = Pick<
  PrismaClient,
  | "$transaction"
  | "workflowApproval"
  | "workflowNodeExecution"
  | "workflowNodeAttempt"
  | "workflowExecutionEvent"
  | "spaceMember"
> &
  ApprovalActorDb;

/** The role id when it is an authorization role of the space's organization. */
export async function workflowApproverGroupIdForSpace(
  db: Pick<PrismaClient, "space" | "authorizationRole">,
  input: { spaceId: string; approverGroupId: string },
): Promise<string | null> {
  const space = await db.space.findUnique({
    where: { id: input.spaceId },
    select: { organizationId: true },
  });
  if (!space) return null;
  const role = await db.authorizationRole.findFirst({
    where: { id: input.approverGroupId, organizationId: space.organizationId },
    select: { id: true },
  });
  return role?.id ?? null;
}

/** Live role ids for a space member, or null when org and space membership do not both hold. */
export async function workflowApproverRoleIds(
  db: ApprovalActorDb,
  input: { spaceId: string; userId: string },
): Promise<readonly string[] | null> {
  const space = await db.space.findUnique({
    where: { id: input.spaceId },
    select: { organizationId: true },
  });
  if (!space) return null;
  const subject = await resolveAuthorizationContext(db, {
    userId: input.userId,
    workspaceId: input.spaceId,
    organizationId: space.organizationId,
  });
  return subject?.roleIds ?? null;
}

export async function resumeWorkflowApproval(
  deps: { prisma: ApprovalDb; jobs: Pick<JobPublisher, "enqueueIn"> },
  input: {
    spaceId: string;
    approvalId: string;
    actorUserId: string;
    claimedUserId?: string;
    presentedDigest: string;
    decision: "approve" | "reject";
    comment?: string;
  },
): Promise<{ decisionNote: string | null }> {
  const comment = workflowApprovalComment(input.comment);
  if (!comment.ok) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow approval comment was rejected",
      "workflow.approval.comment",
    );
  }
  return deps.prisma.$transaction(async (tx) => {
    const approval = await tx.workflowApproval.findFirst({
      where: { id: input.approvalId, spaceId: input.spaceId },
      select: {
        id: true,
        status: true,
        riskLevel: true,
        approverGroupId: true,
        approvalObject: true,
        workflowExecutionId: true,
        workflowExecution: {
          select: {
            id: true,
            status: true,
            startedByUserId: true,
            input: true,
            workflowVersion: { select: { definitionDigest: true } },
          },
        },
        nodeExecution: {
          select: {
            id: true,
            nodeKey: true,
            status: true,
            nextRunAt: true,
            currentOrdinal: true,
            input: true,
          },
        },
      },
    });
    if (!approval) {
      throw new WorkflowExecutionError("NOT_FOUND", "Workflow approval was not found");
    }
    if (!approval.nodeExecution) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Workflow approval cannot resume",
        "workflow.approval.state",
      );
    }
    const member = await tx.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: input.spaceId, userId: input.actorUserId } },
      select: { userId: true },
    });
    const approverGroupId = approval.approverGroupId ?? null;
    const actorRoleIds =
      approverGroupId === null
        ? null
        : await workflowApproverRoleIds(tx, {
            spaceId: input.spaceId,
            userId: input.actorUserId,
          });
    const storedDigest = readApprovalRequestDigest(approval.id, approval.approvalObject);
    const currentDigest = workflowApprovalRequestDigest(
      approval,
      approval.workflowExecution,
      approval.nodeExecution,
    );
    const plan = planWorkflowApprovalResume({
      actorUserId: input.actorUserId,
      claimedUserId: input.claimedUserId,
      actorIsMember: member !== null,
      approverGroupId,
      actorRoleIds,
      storedDigest: storedDigest === currentDigest ? storedDigest : null,
      presentedDigest: input.presentedDigest,
      approvalStatus: readApprovalStatus(approval.status),
      nodeStatus: readNodeStatus(approval.nodeExecution.status, approval.nodeExecution.nextRunAt),
      executionStatus: readExecutionStatus(approval.workflowExecution.status),
      startedByUserId: approval.workflowExecution.startedByUserId,
      decision: input.decision,
    });
    if (!plan.ok) {
      const kind = plan.code === "workflow.approval.forbidden" ? "FORBIDDEN" : "CONFLICT";
      throw new WorkflowExecutionError(kind, "Workflow approval cannot resume", plan.code);
    }
    const decidedAt = new Date();
    const written = await tx.workflowApproval.updateMany({
      where: {
        id: approval.id,
        spaceId: input.spaceId,
        status: { in: storedApprovalStatusFilter(["pending"]) },
        OR: [{ expiresAt: null }, { expiresAt: { gt: decidedAt } }],
      },
      data: {
        status: storedApprovalStatus(plan.approvalStatus),
        decidedByUserId: input.actorUserId,
        decidedAt,
        decisionNote: comment.comment ?? null,
      },
    });
    if (written.count === 0) {
      throw new WorkflowExecutionError(
        "CONFLICT",
        "Workflow approval cannot resume",
        "workflow.approval.closed",
      );
    }
    await tx.workflowNodeExecution.update({
      where: { id_spaceId: { id: approval.nodeExecution.id, spaceId: input.spaceId } },
      data: nodeStatusWrite(plan.nodeStatus),
    });
    if (plan.nodeStatus === "failed") {
      await tx.workflowNodeAttempt.updateMany({
        where: {
          nodeExecutionId: approval.nodeExecution.id,
          spaceId: input.spaceId,
          ordinal: approval.nodeExecution.currentOrdinal ?? 1,
        },
        data: attemptStatusWrite("failed"),
      });
    }
    const max = await tx.workflowExecutionEvent.aggregate({
      where: { workflowExecutionId: approval.workflowExecutionId, spaceId: input.spaceId },
      _max: { seq: true },
    });
    await tx.workflowExecutionEvent.create({
      data: {
        id: randomUUID(),
        spaceId: input.spaceId,
        workflowExecutionId: approval.workflowExecutionId,
        seq: (max._max.seq ?? 0) + 1,
        eventType: WORKFLOW_APPROVAL_DECIDED_KIND,
        nodeKey: approval.nodeExecution.nodeKey,
        actorUserId: input.actorUserId,
        payload: WorkflowApprovalDecidedPayloadSchema.parse({
          approvalId: approval.id,
          decision: plan.approvalStatus,
          riskLevel: readStoredWorkflowApprovalRisk(approval.riskLevel),
          ...(comment.comment !== undefined ? { decisionNote: comment.comment } : {}),
        }),
      },
    });
    const transitionKey = await nextWorkflowScheduleTransitionKey(
      tx,
      approval.workflowExecutionId,
      input.spaceId,
    );
    await deps.jobs.enqueueIn(
      tx as JobTransaction,
      workflowScheduleJob(approval.workflowExecutionId, transitionKey),
    );
    return { decisionNote: comment.comment ?? null };
  });
}
