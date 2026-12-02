import { createHash } from "node:crypto";
import type { WorkflowExecutionStatus, WorkflowNodeExecutionStatus } from "@ella/contracts";
import { WorkflowExecutionError } from "@ella/core";
import { stableJsonValue } from "@ella/core/node/approval-effect-key";
import { z } from "zod";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";
import type { Prisma } from "../generated/prisma/client.js";

/** Serialize cancellation with scheduling and the transactions that start node attempts. */
export async function lockWorkflowExecution(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  input: { spaceId: string; executionId: string },
): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM workflow_executions
    WHERE id = ${input.executionId} AND "spaceId" = ${input.spaceId}
    FOR NO KEY UPDATE
  `;
}

const EXECUTION_TO_STORED: Record<WorkflowExecutionStatus, string> = {
  queued: "PENDING",
  running: "RUNNING",
  waiting_approval: "WAITING_APPROVAL",
  paused: "PAUSED",
  cancelling: "CANCELLING",
  cancelled: "CANCELLED",
  succeeded: "COMPLETED",
  failed: "FAILED",
};

const EXECUTION_FROM_STORED: Record<string, WorkflowExecutionStatus> = {
  PENDING: "queued",
  QUEUED: "queued",
  queued: "queued",
  RUNNING: "running",
  running: "running",
  WAITING_APPROVAL: "waiting_approval",
  waiting_approval: "waiting_approval",
  PAUSED: "paused",
  paused: "paused",
  WAITING_RETRY: "paused",
  CANCELLING: "cancelling",
  cancelling: "cancelling",
  CANCELLED: "cancelled",
  cancelled: "cancelled",
  COMPLETED: "succeeded",
  SUCCEEDED: "succeeded",
  succeeded: "succeeded",
  FAILED: "failed",
  failed: "failed",
  TIMED_OUT: "failed",
};

const NODE_TO_STORED: Record<WorkflowNodeExecutionStatus, string> = {
  pending: "PENDING",
  ready: "READY",
  queued: "QUEUED",
  running: "RUNNING",
  succeeded: "SUCCEEDED",
  failed: "FAILED",
  waiting_approval: "WAITING_APPROVAL",
  retry_wait: "RETRY_WAIT",
  timed_out: "TIMED_OUT",
  cancelled: "CANCELLED",
  skipped: "SKIPPED",
  blocked: "BLOCKED",
};

const NODE_FROM_STORED: Record<string, WorkflowNodeExecutionStatus> = {
  PENDING: "pending",
  pending: "pending",
  READY: "ready",
  ready: "ready",
  QUEUED: "queued",
  queued: "queued",
  RUNNING: "running",
  running: "running",
  SUCCEEDED: "succeeded",
  succeeded: "succeeded",
  FAILED: "failed",
  failed: "failed",
  WAITING_APPROVAL: "waiting_approval",
  waiting_approval: "waiting_approval",
  WAITING: "waiting_approval",
  waiting: "waiting_approval",
  RETRY_WAIT: "retry_wait",
  retry_wait: "retry_wait",
  WAITING_RETRY: "retry_wait",
  TIMED_OUT: "timed_out",
  timed_out: "timed_out",
  CANCELLED: "cancelled",
  cancelled: "cancelled",
  SKIPPED: "skipped",
  skipped: "skipped",
  BLOCKED: "blocked",
  blocked: "blocked",
};

export const WORKFLOW_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "cancelled",
] as const;

export type WorkflowApprovalStatus = (typeof WORKFLOW_APPROVAL_STATUSES)[number];

const APPROVAL_TO_STORED: Record<WorkflowApprovalStatus, string> = {
  pending: "PENDING",
  approved: "APPROVED",
  rejected: "REJECTED",
  expired: "EXPIRED",
  cancelled: "CANCELLED",
};

const APPROVAL_FROM_STORED: Record<string, WorkflowApprovalStatus> = {
  PENDING: "pending",
  pending: "pending",
  APPROVED: "approved",
  approved: "approved",
  REJECTED: "rejected",
  rejected: "rejected",
  EXPIRED: "expired",
  expired: "expired",
  CANCELLED: "cancelled",
  cancelled: "cancelled",
};

const NODE_TERMINAL = new Set<WorkflowNodeExecutionStatus>([
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
  "skipped",
]);

const EXECUTION_TERMINAL = new Set<WorkflowExecutionStatus>(["succeeded", "failed", "cancelled"]);

const NODE_RUN_NONCE = /^workflow-node:([^:]+):([1-9]\d*)$/;

const NodeErrorSchema = z.object({ code: z.string().min(1) }).strict();
const ApprovalObjectSchema = z.object({ requestDigest: z.string().min(1) });

function statusFilter<T extends string>(
  fromStored: Record<string, T>,
  wanted: readonly T[],
): string[] {
  const accepted = new Set<string>(wanted);
  return Object.entries(fromStored)
    .filter((entry): entry is [string, T] => accepted.has(entry[1]))
    .map(([stored]) => stored);
}

export function storedExecutionStatus(status: WorkflowExecutionStatus): string {
  return EXECUTION_TO_STORED[status];
}

export function readExecutionStatus(stored: string): WorkflowExecutionStatus {
  const status = EXECUTION_FROM_STORED[stored];
  if (!status) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Workflow execution status is not recognized",
      "workflow.status.unknown",
    );
  }
  return status;
}

export function storedExecutionStatusFilter(
  statuses: readonly WorkflowExecutionStatus[],
): string[] {
  return statusFilter(EXECUTION_FROM_STORED, statuses);
}

export function executionStatusWrite(status: WorkflowExecutionStatus): {
  status: string;
  finishedAt?: Date;
} {
  if (EXECUTION_TERMINAL.has(status)) {
    return { status: storedExecutionStatus(status), finishedAt: new Date() };
  }
  return { status: storedExecutionStatus(status) };
}

export function storedNodeStatus(status: WorkflowNodeExecutionStatus): string {
  return NODE_TO_STORED[status];
}

export function readNodeStatus(
  stored: string,
  nextRunAt?: Date | null,
): WorkflowNodeExecutionStatus {
  if ((stored === "WAITING" || stored === "waiting") && nextRunAt) return "running";
  const status = NODE_FROM_STORED[stored];
  if (!status) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Workflow node status is not recognized",
      "workflow.status.unknown",
    );
  }
  return status;
}

export function storedNodeStatusFilter(statuses: readonly WorkflowNodeExecutionStatus[]): string[] {
  return statusFilter(NODE_FROM_STORED, statuses);
}

export function nodeStatusWrite(status: WorkflowNodeExecutionStatus): {
  status: string;
  finishedAt?: Date;
} {
  if (NODE_TERMINAL.has(status)) {
    return { status: storedNodeStatus(status), finishedAt: new Date() };
  }
  return { status: storedNodeStatus(status) };
}

export function storedApprovalStatus(status: WorkflowApprovalStatus): string {
  return APPROVAL_TO_STORED[status];
}

export function readApprovalStatus(stored: string): WorkflowApprovalStatus {
  const status = APPROVAL_FROM_STORED[stored];
  if (!status) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      "Workflow approval status is not recognized",
      "workflow.status.unknown",
    );
  }
  return status;
}

export function storedApprovalStatusFilter(statuses: readonly WorkflowApprovalStatus[]): string[] {
  return statusFilter(APPROVAL_FROM_STORED, statuses);
}

export function attemptStatusWrite(status: "running"): { status: string; startedAt: Date };
export function attemptStatusWrite(status: "succeeded" | "failed"): {
  status: string;
  finishedAt: Date;
};
export function attemptStatusWrite(status: "running" | "succeeded" | "failed"): {
  status: string;
  startedAt?: Date;
  finishedAt?: Date;
} {
  if (status === "running") return { status: "RUNNING", startedAt: new Date() };
  if (status === "succeeded") return { status: "SUCCEEDED", finishedAt: new Date() };
  return { status: "FAILED", finishedAt: new Date() };
}

export function isPublishedWorkflowVersion(status: string): boolean {
  return status === "published" || status === "PUBLISHED";
}

export function workflowNodeTypeIs(type: string, expected: string): boolean {
  return type.toLowerCase() === expected.toLowerCase();
}

export function workflowNodeRunNonce(nodeExecutionId: string, ordinal: number): string {
  return `workflow-node:${nodeExecutionId}:${ordinal}`;
}

export function workflowNodeRunFromNonce(
  nonce: string | null | undefined,
): { nodeExecutionId: string; ordinal: number } | null {
  if (!nonce) return null;
  const match = NODE_RUN_NONCE.exec(nonce);
  if (!match) return null;
  return { nodeExecutionId: match[1]!, ordinal: Number(match[2]) };
}

export function workflowNodeErrorJson(code: string): { code: string } {
  return { code };
}

export function readWorkflowNodeErrorCode(nodeExecutionId: string, value: unknown): string | null {
  if (value == null) return null;
  const parsed = readJsonColumn(
    NodeErrorSchema,
    value,
    { table: "workflow_node_executions", column: "error", id: nodeExecutionId },
    { fallback: { code: "" } },
  );
  return parsed.code === "" ? null : parsed.code;
}

export function readApprovalRequestDigest(approvalId: string, value: unknown): string | null {
  if (value == null) return null;
  try {
    return readJsonColumn(
      ApprovalObjectSchema,
      value,
      { table: "workflow_approvals", column: "approvalObject", id: approvalId },
      "reject",
    ).requestDigest;
  } catch (error) {
    if (error instanceof JsonColumnMismatchError) return null;
    throw error;
  }
}

export function workflowApprovalRequestDigest(
  approval: { id: string; approverGroupId: string | null; riskLevel: string },
  execution: {
    id: string;
    startedByUserId: string;
    input: unknown;
    workflowVersion: { definitionDigest: string };
  },
  node: { id: string; currentOrdinal: number | null; input: unknown },
): string {
  const snapshot = {
    approvalId: approval.id,
    approverGroupId: approval.approverGroupId,
    riskLevel: approval.riskLevel,
    executionId: execution.id,
    startedByUserId: execution.startedByUserId,
    definitionDigest: execution.workflowVersion.definitionDigest,
    workflowInput: execution.input,
    nodeExecutionId: node.id,
    ordinal: node.currentOrdinal ?? 1,
    nodeInput: node.input,
  };
  return `sha256:${createHash("sha256").update(stableJsonValue(snapshot)).digest("hex")}`;
}
