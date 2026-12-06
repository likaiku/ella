import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowExecutionStatus,
  WorkflowFailurePolicy,
  WorkflowNodeExecutionStatus,
} from "@ella/contracts";
import type { ClientErrorKind } from "../primitives/client-error.js";
import { ClientError } from "../primitives/client-error.js";

export class WorkflowExecutionError extends ClientError {
  constructor(kind: ClientErrorKind, message: string, code?: string, options?: ErrorOptions) {
    super(kind, message, code ?? kind, options);
    this.name = "WorkflowExecutionError";
  }
}

const TERMINAL_EXECUTION: ReadonlySet<WorkflowExecutionStatus> = new Set([
  "succeeded",
  "failed",
  "cancelled",
]);

const TERMINAL_NODE_SUCCESS: ReadonlySet<WorkflowNodeExecutionStatus> = new Set(["succeeded"]);
const TERMINAL_NODE_SKIPPED: WorkflowNodeExecutionStatus = "skipped";
const EXECUTION_TRANSITIONS: Record<WorkflowExecutionStatus, readonly WorkflowExecutionStatus[]> = {
  queued: ["running", "failed", "cancelled"],
  running: ["succeeded", "failed", "waiting_approval", "paused", "cancelling", "cancelled"],
  waiting_approval: ["running", "failed", "cancelling", "cancelled"],
  paused: ["running", "failed", "cancelling", "cancelled"],
  cancelling: ["cancelled", "failed"],
  succeeded: [],
  failed: [],
  cancelled: [],
};

const NODE_TRANSITIONS: Record<
  WorkflowNodeExecutionStatus,
  readonly WorkflowNodeExecutionStatus[]
> = {
  pending: ["ready", "skipped", "failed", "blocked", "cancelled"],
  ready: ["queued", "cancelled"],
  queued: ["running", "cancelled"],
  running: [
    "succeeded",
    "failed",
    "waiting_approval",
    "retry_wait",
    "timed_out",
    "cancelled",
    "blocked",
  ],
  waiting_approval: ["running", "succeeded", "failed", "cancelled"],
  retry_wait: ["queued", "failed", "cancelled"],
  succeeded: [],
  failed: ["queued", "cancelled"],
  timed_out: [],
  cancelled: [],
  skipped: [],
  blocked: ["cancelled"],
};

export function assertWorkflowExecutionTransition(
  from: WorkflowExecutionStatus,
  to: WorkflowExecutionStatus,
): WorkflowExecutionStatus {
  if (from === to) return to;
  if (TERMINAL_EXECUTION.has(from)) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      `Workflow execution cannot leave terminal status ${from}`,
      "workflow.execution.terminal",
    );
  }
  if (!EXECUTION_TRANSITIONS[from].includes(to)) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      `Illegal workflow execution transition ${from} -> ${to}`,
      "workflow.execution.transition",
    );
  }
  return to;
}

export function assertWorkflowNodeExecutionTransition(
  from: WorkflowNodeExecutionStatus,
  to: WorkflowNodeExecutionStatus,
): WorkflowNodeExecutionStatus {
  if (from === to) return to;
  if (!NODE_TRANSITIONS[from].includes(to)) {
    throw new WorkflowExecutionError(
      "CONFLICT",
      `Illegal node execution transition ${from} -> ${to}`,
      "workflow.node.transition",
    );
  }
  return to;
}

function incomingEdges(definition: WorkflowDefinition): Map<string, WorkflowEdge[]> {
  const map = new Map<string, WorkflowEdge[]>(definition.nodes.map((node) => [node.nodeKey, []]));
  for (const edge of definition.edges) map.get(edge.target)?.push(edge);
  return map;
}

function edgeSatisfied(
  edge: WorkflowEdge,
  states: Map<string, WorkflowNodeExecutionStatus>,
): boolean {
  const source = states.get(edge.source);
  if (!source) return false;
  if (source === TERMINAL_NODE_SKIPPED && edge.when) return true;
  if (source === TERMINAL_NODE_SKIPPED) return false;
  if (!TERMINAL_NODE_SUCCESS.has(source)) return false;
  return true;
}

function edgeJoinPolicy(edge: WorkflowEdge): "all_success" | "any_success" {
  if ("joinPolicy" in edge && edge.joinPolicy === "any_success") return "any_success";
  return "all_success";
}

function joinReady(
  edges: WorkflowEdge[],
  states: Map<string, WorkflowNodeExecutionStatus>,
): boolean {
  if (edges.length === 0) return true;
  const policies = edges.map((edge) => edgeJoinPolicy(edge));
  const anySuccess = policies.some((policy) => policy === "any_success");
  const satisfied = edges.filter((edge) => edgeSatisfied(edge, states));
  if (anySuccess) return satisfied.length > 0;
  return satisfied.length === edges.length;
}

/** Pending nodes whose inbound join policy is satisfied in the persisted DAG. */
export function readyWorkflowNodeKeys(
  definition: WorkflowDefinition,
  states: Map<string, WorkflowNodeExecutionStatus>,
): string[] {
  const incoming = incomingEdges(definition);
  const ready: string[] = [];
  for (const node of definition.nodes) {
    const status = states.get(node.nodeKey);
    if (status !== "pending") continue;
    const edges = incoming.get(node.nodeKey) ?? [];
    if (edges.length === 0) {
      ready.push(node.nodeKey);
      continue;
    }
    if (joinReady(edges, states)) ready.push(node.nodeKey);
  }
  return ready.sort();
}

/** v2 treats a skipped direct predecessor as a deterministic failure for a pending node. */
export function failedBySkippedPredecessorKeys(
  definition: WorkflowDefinition,
  states: Map<string, WorkflowNodeExecutionStatus>,
): string[] {
  if (definition.ioVersion !== 2) return [];
  const incoming = incomingEdges(definition);
  const failed: string[] = [];
  for (const node of definition.nodes) {
    if (states.get(node.nodeKey) !== "pending") continue;
    const hasSkippedPredecessor = (incoming.get(node.nodeKey) ?? []).some(
      (edge) => states.get(edge.source) === "skipped",
    );
    if (hasSkippedPredecessor) failed.push(node.nodeKey);
  }
  return failed;
}

const FAILED_NODE_STATUSES: ReadonlySet<WorkflowNodeExecutionStatus> = new Set([
  "failed",
  "timed_out",
  "blocked",
]);

const IN_FLIGHT_NODE_STATUSES: ReadonlySet<WorkflowNodeExecutionStatus> = new Set([
  "queued",
  "running",
]);

export function workflowEndsAreDone(
  definition: WorkflowDefinition,
  states: Map<string, WorkflowNodeExecutionStatus>,
): boolean {
  const endNodes = definition.nodes.filter((node) => node.type === "end");
  if (endNodes.length === 0) return false;
  return endNodes.every((node) => {
    const status = states.get(node.nodeKey);
    return (
      status === "succeeded" || (definition.ioVersion === 2 && status === TERMINAL_NODE_SKIPPED)
    );
  });
}

/** Default policy stops the run when any node has failed. Continue leaves siblings runnable. */
export function workflowFailureStopsRun(
  policy: WorkflowFailurePolicy | undefined,
  statuses: Iterable<WorkflowNodeExecutionStatus>,
): boolean {
  if (policy === "continue") return false;
  for (const status of statuses) {
    if (FAILED_NODE_STATUSES.has(status)) return true;
  }
  return false;
}

/** Queues only as many ready nodes as the concurrency cap still allows. */
export function workflowReadyWithinCap(
  readyKeys: readonly string[],
  inFlight: number,
  cap: number,
): string[] {
  const room = Math.max(0, cap - inFlight);
  return readyKeys.slice(0, room);
}

export function workflowInFlightCount(statuses: Iterable<WorkflowNodeExecutionStatus>): number {
  let count = 0;
  for (const status of statuses) {
    if (IN_FLIGHT_NODE_STATUSES.has(status)) count += 1;
  }
  return count;
}

export function workflowScheduleJobKey(executionId: string, transitionKey: string): string {
  return `workflow:schedule:${executionId}:${transitionKey}`;
}

const AUTOMATIC_RETRY_NODE_TYPES: ReadonlySet<string> = new Set([
  "condition",
  "transform",
  "delay",
  "end",
]);

/**
 * Only nodes without a durable external side effect retry by themselves. A Tool
 * or Agent node is retried by a person, so a new attempt cannot repeat an
 * effect that already left the product under a new idempotency key.
 */
export function workflowNodeAllowsAutomaticRetry(type: string): boolean {
  return AUTOMATIC_RETRY_NODE_TYPES.has(type.toLowerCase());
}

/** The next business ordinal for an automatic retry, or null when the budget is spent. */
export function workflowAutomaticRetryOrdinal(input: {
  maxRetries: number | undefined;
  currentOrdinal: number | null;
}): number | null {
  const maxRetries = input.maxRetries ?? 0;
  if (maxRetries <= 0) return null;
  const current = input.currentOrdinal ?? 1;
  if (current > maxRetries) return null;
  return current + 1;
}

export function workflowExecuteNodeJobKey(nodeExecutionId: string, ordinal: number): string {
  return `workflow:node:${nodeExecutionId}:${ordinal}`;
}
