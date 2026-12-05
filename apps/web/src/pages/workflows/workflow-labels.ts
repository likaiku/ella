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

export function workflowVersionStatusLabel(status: string): string {
  if (status === "published") return t`Published`;
  if (status === "draft") return t`Draft`;
  return status;
}
