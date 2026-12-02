export type WorkflowApprovalPlan =
  | { ok: false; code: string }
  | {
      ok: true;
      approvalStatus: "approved" | "rejected";
      nodeStatus: "running" | "failed";
      schedule: boolean;
    };

/**
 * An unbound approval stays visible to the current approver. A stored group id
 * must be one of the actor's live role ids; a missing list fails closed.
 */
export function workflowApprovalActorHasGroup(
  approverGroupId: string | null,
  roleIds: readonly string[] | null,
): boolean {
  if (approverGroupId == null) return true;
  return roleIds?.includes(approverGroupId) === true;
}

/** The server actor is the approver. A body user id that disagrees is rejected. */
export function planWorkflowApprovalResume(input: {
  actorUserId: string;
  claimedUserId?: string;
  actorIsMember: boolean;
  storedDigest: string;
  presentedDigest: string;
  approvalStatus: string;
  nodeStatus: string;
  executionStatus?: string;
  startedByUserId?: string;
  approverGroupId?: string | null;
  actorRoleIds?: readonly string[] | null;
  decision: "approve" | "reject";
}): WorkflowApprovalPlan {
  if (input.claimedUserId !== undefined && input.claimedUserId !== input.actorUserId) {
    return { ok: false, code: "workflow.approval.actor" };
  }
  if (!input.actorIsMember) return { ok: false, code: "workflow.approval.forbidden" };
  if (input.startedByUserId !== undefined && input.actorUserId === input.startedByUserId) {
    return { ok: false, code: "workflow.approval.creator" };
  }
  if (
    input.approverGroupId != null &&
    !workflowApprovalActorHasGroup(input.approverGroupId, input.actorRoleIds ?? null)
  ) {
    return { ok: false, code: "workflow.approval.forbidden" };
  }
  if (input.storedDigest !== input.presentedDigest) {
    return { ok: false, code: "workflow.approval.stale" };
  }
  if (input.approvalStatus !== "pending") return { ok: false, code: "workflow.approval.closed" };
  if (
    input.executionStatus !== undefined &&
    input.executionStatus !== "running" &&
    input.executionStatus !== "waiting_approval" &&
    input.executionStatus !== "paused"
  ) {
    return { ok: false, code: "workflow.approval.closed" };
  }
  if (input.nodeStatus !== "waiting_approval") {
    return { ok: false, code: "workflow.approval.state" };
  }
  if (input.decision === "approve") {
    return { ok: true, approvalStatus: "approved", nodeStatus: "running", schedule: true };
  }
  return { ok: true, approvalStatus: "rejected", nodeStatus: "failed", schedule: false };
}
