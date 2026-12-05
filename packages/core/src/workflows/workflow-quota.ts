import type { WorkflowDefinition } from "@ella/contracts";
import * as z from "zod";
import { WorkflowExecutionError } from "./workflow-execution.js";

/**
 * The statuses that occupy one concurrency slot. Everything terminal stays out, so a Space's
 * finished runs never block a new one.
 */
export const ACTIVE_WORKFLOW_EXECUTION_STATUSES = [
  "queued",
  "running",
  "waiting_approval",
  "paused",
  "cancelling",
] as const;

/** What an operator may set on an organization, or on one Space to override it. */
export const WorkflowQuotaSchema = z
  .object({
    maxNodes: z.number().int().positive().optional(),
    maxConcurrentRuns: z.number().int().positive().optional(),
    maxRunDurationMs: z.number().int().positive().optional(),
    maxPayloadBytes: z.number().int().positive().optional(),
  })
  .strict();

export type WorkflowQuotaConfig = z.infer<typeof WorkflowQuotaSchema>;
export type WorkflowQuota = Required<WorkflowQuotaConfig>;

/** The rollout defaults: enough for real workflows, small enough to keep one Space bounded. */
export const DEFAULT_WORKFLOW_QUOTA: WorkflowQuota = {
  maxNodes: 40,
  maxConcurrentRuns: 3,
  maxRunDurationMs: 30 * 60_000,
  maxPayloadBytes: 256 * 1024,
};

/** A Space's setting wins over its organization's, which wins over the rollout defaults. */
export function resolveWorkflowQuota(
  organization: WorkflowQuotaConfig,
  space: WorkflowQuotaConfig,
): WorkflowQuota {
  return {
    maxNodes: space.maxNodes ?? organization.maxNodes ?? DEFAULT_WORKFLOW_QUOTA.maxNodes,
    maxConcurrentRuns:
      space.maxConcurrentRuns ??
      organization.maxConcurrentRuns ??
      DEFAULT_WORKFLOW_QUOTA.maxConcurrentRuns,
    maxRunDurationMs:
      space.maxRunDurationMs ??
      organization.maxRunDurationMs ??
      DEFAULT_WORKFLOW_QUOTA.maxRunDurationMs,
    maxPayloadBytes:
      space.maxPayloadBytes ??
      organization.maxPayloadBytes ??
      DEFAULT_WORKFLOW_QUOTA.maxPayloadBytes,
  };
}

export function workflowJsonByteSize(value: unknown): number {
  if (value === undefined) return 0;
  const json = JSON.stringify(value);
  return json === undefined ? 0 : new TextEncoder().encode(json).byteLength;
}

function declaredDurationMs(node: WorkflowDefinition["nodes"][number]): number {
  const timeout = typeof node.timeoutMs === "number" ? node.timeoutMs : 0;
  const delay =
    node.type === "delay" && typeof node.config.delayMs === "number" ? node.config.delayMs : 0;
  return timeout + delay;
}

/**
 * Rejects a definition that could not stay inside the Space's budget. The duration check is a
 * static worst case: every declared timeout and delay, which a run can never exceed in total.
 */
export function assertWorkflowDefinitionWithinQuota(
  definition: WorkflowDefinition,
  quota: WorkflowQuota,
): void {
  if (definition.nodes.length > quota.maxNodes) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      `A workflow can have at most ${quota.maxNodes} nodes`,
      "workflow.quota.nodes",
    );
  }
  const declared = definition.nodes.reduce((total, node) => total + declaredDurationMs(node), 0);
  if (declared > quota.maxRunDurationMs) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "This workflow can run longer than this Space allows",
      "workflow.quota.duration",
    );
  }
  assertWorkflowPayloadWithinQuota(definition, quota, "workflow.quota.payload");
}

export function assertWorkflowPayloadWithinQuota(
  value: unknown,
  quota: WorkflowQuota,
  code: string,
): void {
  if (workflowJsonByteSize(value) > quota.maxPayloadBytes) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "This workflow payload is larger than this Space allows",
      code,
    );
  }
}

export function assertWorkflowRunConcurrency(activeRuns: number, quota: WorkflowQuota): void {
  if (activeRuns >= quota.maxConcurrentRuns) {
    throw new WorkflowExecutionError(
      "TOO_MANY_REQUESTS",
      `This Space already has ${quota.maxConcurrentRuns} running workflows`,
      "workflow.quota.concurrency",
    );
  }
}
