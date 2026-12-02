import type { WorkflowNodeExecutionStatus } from "@ella/contracts";
import { workflowRunTerminalSourceKey } from "@ella/contracts";

export const WORKFLOW_AGENT_RUN_TRIGGER = "workflow";
export const WORKFLOW_TOOL_RUN_TRIGGER = "workflow_tool";

export type WorkflowRunTerminalPhase = "pending" | "final";

export type WorkflowAgentActor =
  | { kind: "user"; userId: string }
  | { kind: "service"; principalId: string; mappedUserId: string | null };

/** Service principals without a mapped security identity must not drive agent runs. */
export function assertWorkflowAgentActor(actor: WorkflowAgentActor): string {
  if (actor.kind === "user") return actor.userId;
  if (actor.mappedUserId) return actor.mappedUserId;
  throw new WorkflowAgentActorError();
}

export class WorkflowAgentActorError extends Error {
  constructor() {
    super("Workflow agent execution requires a mapped user identity");
    this.name = "WorkflowAgentActorError";
  }
}

const CLEANUP_PENDING_RUN: ReadonlySet<string> = new Set(["cancelled", "failed"]);

/** Gaps: cleanupCompletedAt on run_control_requests is not read here (schema-stable); run status only. */
export function workflowRunCleanupStillPending(
  persistedRunStatus: string,
  cleanupComplete: boolean,
): boolean {
  if (cleanupComplete) return false;
  return CLEANUP_PENDING_RUN.has(persistedRunStatus);
}

export type WorkflowRunSettlementInput = {
  persistedRunStatus: string;
  cleanupComplete: boolean;
  /** Best-effort payload from the hook job; never overrides persistedRunStatus. */
  payloadRunStatus?: string;
  nodeStatus: WorkflowNodeExecutionStatus;
  /** Persisted Run deadline failure. Does not change cancellation. */
  deadlineExceeded?: boolean;
};

export type WorkflowRunSettlementPlan =
  | { action: "none"; reason: "payload_mismatch" | "cleanup_pending" | "no_mapping" }
  | { action: "advance_node"; to: WorkflowNodeExecutionStatus; scheduleAfter: boolean };

/** Map a persisted run status to workflow node settlement after optional cleanup. */
export function planWorkflowRunSettlement(
  input: WorkflowRunSettlementInput,
): WorkflowRunSettlementPlan {
  if (input.payloadRunStatus && input.payloadRunStatus !== input.persistedRunStatus) {
    return { action: "none", reason: "payload_mismatch" };
  }
  if (workflowRunCleanupStillPending(input.persistedRunStatus, input.cleanupComplete)) {
    return { action: "none", reason: "cleanup_pending" };
  }
  const mapped = mapRunStatusToWorkflowNode(
    input.persistedRunStatus,
    input.cleanupComplete,
    input.deadlineExceeded === true,
  );
  if (!mapped) return { action: "none", reason: "no_mapping" };
  if (mapped === input.nodeStatus) return { action: "none", reason: "no_mapping" };
  return {
    action: "advance_node",
    to: mapped,
    scheduleAfter:
      mapped === "succeeded" ||
      mapped === "failed" ||
      mapped === "cancelled" ||
      mapped === "timed_out",
  };
}

export function mapRunStatusToWorkflowNode(
  runStatus: string,
  cleanupComplete: boolean,
  deadlineExceeded = false,
): WorkflowNodeExecutionStatus | null {
  if (workflowRunCleanupStillPending(runStatus, cleanupComplete)) return null;
  switch (runStatus) {
    case "completed":
      return "succeeded";
    case "failed":
      return deadlineExceeded ? "timed_out" : "failed";
    case "cancelled":
      return "cancelled";
    default:
      return null;
  }
}

export function parseWorkflowRunTerminalSourceKey(
  transitionKey: string,
): { runId: string; phase: WorkflowRunTerminalPhase } | null {
  const match = /^run-terminal:([^:]+):(pending|final)$/.exec(transitionKey);
  if (!match) return null;
  return { runId: match[1]!, phase: match[2] as WorkflowRunTerminalPhase };
}

export function workflowRunTerminalScheduleKey(runId: string, cleanupComplete: boolean): string {
  return workflowRunTerminalSourceKey(runId, cleanupComplete ? "final" : "pending");
}
