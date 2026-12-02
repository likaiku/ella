import * as z from "zod";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";

export const WORKFLOW_EXECUTION_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "waiting_approval",
  "paused",
  "cancelling",
  "cancelled",
] as const;

export const WORKFLOW_NODE_EXECUTION_STATUSES = [
  "pending",
  "ready",
  "queued",
  "running",
  "succeeded",
  "failed",
  "waiting_approval",
  "retry_wait",
  "timed_out",
  "cancelled",
  "skipped",
  "blocked",
] as const;

export type WorkflowExecutionStatus = (typeof WORKFLOW_EXECUTION_STATUSES)[number];
export type WorkflowNodeExecutionStatus = (typeof WORKFLOW_NODE_EXECUTION_STATUSES)[number];

export const WorkflowScheduleJobPayloadSchema = z
  .object({
    executionId: z.string().min(1),
    transitionKey: z.string().min(1).max(128),
  })
  .strict();

export const WorkflowExecuteNodeJobPayloadSchema = z
  .object({
    nodeExecutionId: z.string().min(1),
    ordinal: z.number().int().positive(),
  })
  .strict();

export type WorkflowScheduleJobPayload = z.infer<typeof WorkflowScheduleJobPayloadSchema>;
export type WorkflowExecuteNodeJobPayload = z.infer<typeof WorkflowExecuteNodeJobPayloadSchema>;

export const WORKFLOW_SCHEDULE_EVENT_KIND = "schedule.transition";
export const WORKFLOW_EXECUTION_STARTED_KIND = "execution.started";
export const WORKFLOW_RUN_TERMINAL_HOOK_KIND = "run.terminal.hook";
export const WORKFLOW_AGENT_STARTED_KIND = "agent.started";

export const WorkflowRunTerminalHookPayloadSchema = z
  .object({
    sourceKey: z.string().min(1).max(200),
    runId: z.string().min(1),
    cleanupComplete: z.boolean(),
    /** Ignored at settlement; persisted run status is authoritative. */
    runStatus: z.string().min(1).optional(),
  })
  .strict();

export const WorkflowAgentStartedPayloadSchema = z
  .object({
    nodeExecutionId: z.string().min(1),
    ordinal: z.number().int().positive(),
    runId: z.string().min(1),
    botId: z.string().min(1),
    configDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();

export type WorkflowRunTerminalHookPayload = z.infer<typeof WorkflowRunTerminalHookPayloadSchema>;
export type WorkflowAgentStartedPayload = z.infer<typeof WorkflowAgentStartedPayloadSchema>;

/** One tool call a workflow run executes, then stops. Stored as that run's task prompt. */
export const WorkflowToolActionSchema = z
  .object({
    kind: z.literal("workflow.tool"),
    botId: z.string().min(1).max(200),
    toolName: z.string().min(1).max(200),
    arguments: z.record(z.string(), z.unknown()),
    executionId: z.string().min(1).max(200),
  })
  .strict();

export type WorkflowToolAction = z.infer<typeof WorkflowToolActionSchema>;

export function workflowToolExecutionId(nodeExecutionId: string, ordinal: number): string {
  return `workflow-tool:${nodeExecutionId}:${ordinal}`;
}

export function workflowToolActionPrompt(action: WorkflowToolAction): string {
  return JSON.stringify(WorkflowToolActionSchema.parse(action));
}

/**
 * Absent when the prompt is an agent instruction.
 * Invalid when it claims to be a tool action and is not.
 */
export function readWorkflowToolPrompt(prompt: string): "absent" | "invalid" | WorkflowToolAction {
  let value: unknown;
  try {
    value = JSON.parse(prompt);
  } catch {
    return "absent";
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return "absent";
  if ((value as { kind?: unknown }).kind !== "workflow.tool") return "absent";
  const parsed = WorkflowToolActionSchema.safeParse(value);
  if (!parsed.success || findSensitivePayloadKey(parsed.data)) return "invalid";
  return parsed.data;
}

/** Stable idempotency key for a run terminal hook phase. */
export function workflowRunTerminalSourceKey(runId: string, phase: "pending" | "final"): string {
  return `run-terminal:${runId}:${phase}`;
}
