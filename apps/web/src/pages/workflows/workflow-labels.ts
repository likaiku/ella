import type { BusinessRiskLevel, WorkflowNodeType } from "@ella/contracts";
import { t } from "@lingui/core/macro";

export function workflowNodeTypeLabel(type: WorkflowNodeType): string {
  switch (type) {
    case "agent":
      return t`Agent`;
    case "tool":
      return t`Tool`;
    case "condition":
      return t`Condition`;
    case "transform":
      return t`Transform`;
    case "delay":
      return t`Delay`;
    case "approval":
      return t`Approval`;
    case "end":
      return t`End`;
    default:
      return type;
  }
}

export function workflowRiskLabel(level: BusinessRiskLevel): string {
  switch (level) {
    case "READ_ONLY":
      return t`Read only`;
    case "LOW_RISK_WRITE":
      return t`Low-risk write`;
    case "HIGH_RISK_WRITE":
      return t`High-risk write`;
    case "FINANCIAL":
      return t`Financial`;
    case "EXTERNAL_COMMUNICATION":
      return t`External communication`;
  }
}

/** A stored approval risk, labeled when recognized and otherwise left as stored. */
export function workflowStoredRiskLabel(value: string): string {
  switch (value) {
    case "READ_ONLY":
    case "LOW_RISK_WRITE":
    case "HIGH_RISK_WRITE":
    case "FINANCIAL":
    case "EXTERNAL_COMMUNICATION":
      return workflowRiskLabel(value);
    default:
      return value;
  }
}

export function workflowVersionStatusLabel(status: string): string {
  if (status === "published") return t`Published`;
  if (status === "draft") return t`Draft`;
  return status;
}

/** One label for both a run and a node, since the stored statuses overlap. */
export function workflowRunStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return t`Pending`;
    case "ready":
      return t`Ready`;
    case "queued":
      return t`Queued`;
    case "running":
      return t`Running`;
    case "waiting_approval":
      return t`Waiting for approval`;
    case "retry_wait":
      return t`Waiting to retry`;
    case "paused":
      return t`Paused`;
    case "cancelling":
      return t`Cancelling`;
    case "cancelled":
      return t`Cancelled`;
    case "succeeded":
      return t`Succeeded`;
    case "failed":
      return t`Failed`;
    case "timed_out":
      return t`Timed out`;
    case "skipped":
      return t`Skipped`;
    case "blocked":
      return t`Blocked`;
    default:
      return status;
  }
}
