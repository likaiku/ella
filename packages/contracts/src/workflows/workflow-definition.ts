import * as z from "zod";
import { workflowApprovalNodeRisk } from "./workflow-approval.js";

export const WORKFLOW_DEFINITION_SCHEMA_VERSION = 1 as const;

/**
 * Node types recognized by the V6 compiler. Parallel and Join are expressed as
 * first-class types here for authoring, but their execution semantics are
 * derived from the DAG shape (fan-out / fan-in) rather than a separate runtime.
 * Per-node config shape is validated by the executor that owns each type.
 */
export const WORKFLOW_NODE_TYPES = [
  "agent",
  "tool",
  "condition",
  "parallel",
  "join",
  "approval",
  "delay",
  "transform",
  "notification",
  "webhook",
  "end",
] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];
export const WorkflowNodeTypeSchema = z.enum(WORKFLOW_NODE_TYPES);

/**
 * Node types the first phase executes. Fan-out and fan-in are the DAG shape, so
 * `parallel` and `join` are not runtime nodes; `notification` reuses the existing
 * notification system and `webhook` is deferred to V10.
 */
export const WORKFLOW_EXECUTABLE_NODE_TYPES = [
  "agent",
  "tool",
  "condition",
  "transform",
  "delay",
  "approval",
  "end",
] as const;
const EXECUTABLE_NODE_TYPES: ReadonlySet<string> = new Set(WORKFLOW_EXECUTABLE_NODE_TYPES);

export const WORKFLOW_FAILURE_POLICIES = ["fail_fast", "continue", "retry", "compensate"] as const;
export type WorkflowFailurePolicy = (typeof WORKFLOW_FAILURE_POLICIES)[number];

export const WORKFLOW_MAX_NODES = 200;
export const WORKFLOW_MAX_EDGES = 1000;
export const WORKFLOW_MAX_DEPTH = 50;

const NodeKey = z.string().min(1).max(120);
const JsonObject = z.record(z.string(), z.unknown());

const WorkflowNodeSchema = z.strictObject({
  nodeKey: NodeKey,
  type: WorkflowNodeTypeSchema,
  config: JsonObject.default({}),
  inputMapping: JsonObject.optional(),
  outputMapping: JsonObject.optional(),
  retry: z
    .strictObject({
      maxRetries: z.number().int().min(0).max(20).default(0),
    })
    .optional(),
  timeoutMs: z.number().int().min(0).max(86_400_000).optional(),
  failurePolicy: z.enum(WORKFLOW_FAILURE_POLICIES).optional(),
  ui: z.strictObject({ x: z.number(), y: z.number() }).optional(),
});

const WorkflowEdgeSchema = z.strictObject({
  source: NodeKey,
  target: NodeKey,
  when: z.string().min(1).max(64).optional(),
  joinPolicy: z.enum(["all_success", "any_success"]).optional(),
});

export const WorkflowDefinitionV1Schema = z
  .strictObject({
    schemaVersion: z.literal(WORKFLOW_DEFINITION_SCHEMA_VERSION),
    /** Version 2 enables direct-predecessor references; omitted retains legacy node inputs. */
    ioVersion: z.literal(2).optional(),
    nodes: z.array(WorkflowNodeSchema).min(1).max(WORKFLOW_MAX_NODES),
    edges: z.array(WorkflowEdgeSchema).max(WORKFLOW_MAX_EDGES),
    failurePolicy: z.enum(["fail_fast", "continue"]).optional(),
    inputSchema: JsonObject.optional(),
    outputSchema: JsonObject.optional(),
  })
  .superRefine((definition, ctx) => {
    const seen = new Set<string>();
    for (const [index, node] of definition.nodes.entries()) {
      if (seen.has(node.nodeKey)) {
        ctx.addIssue({
          code: "custom",
          message: "Node keys must be unique",
          path: ["nodes", index, "nodeKey"],
        });
      }
      seen.add(node.nodeKey);
    }
    for (const [index, edge] of definition.edges.entries()) {
      if (!seen.has(edge.source)) {
        ctx.addIssue({
          code: "custom",
          message: "Edge references an unknown source node",
          path: ["edges", index, "source"],
        });
      }
      if (!seen.has(edge.target)) {
        ctx.addIssue({
          code: "custom",
          message: "Edge references an unknown target node",
          path: ["edges", index, "target"],
        });
      }
      if (edge.source === edge.target) {
        ctx.addIssue({
          code: "custom",
          message: "A node cannot transition to itself",
          path: ["edges", index],
        });
      }
    }
  });

export type WorkflowDefinitionV1 = z.infer<typeof WorkflowDefinitionV1Schema>;
export type WorkflowDefinition = WorkflowDefinitionV1;
export type WorkflowNode = WorkflowDefinitionV1["nodes"][number];
export type WorkflowEdge = WorkflowDefinitionV1["edges"][number];

export const WorkflowDefinitionIssuePathSchema = z.array(
  z.union([z.string(), z.number().int().nonnegative()]),
);
export const WorkflowDefinitionIssueSchema = z.strictObject({
  code: z.string().min(1),
  path: WorkflowDefinitionIssuePathSchema,
  message: z.string().min(1),
});
export type WorkflowDefinitionIssuePath = z.infer<typeof WorkflowDefinitionIssuePathSchema>;
export type WorkflowDefinitionIssue = z.infer<typeof WorkflowDefinitionIssueSchema>;

export const WorkflowValidationStatusSchema = z.enum(["ok", "blocked"]);
export const WorkflowDefinitionValidationReportSchema = z.strictObject({
  status: WorkflowValidationStatusSchema,
  issues: z.array(WorkflowDefinitionIssueSchema),
});
export type WorkflowValidationStatus = z.infer<typeof WorkflowValidationStatusSchema>;
export type WorkflowDefinitionValidationReport = z.infer<
  typeof WorkflowDefinitionValidationReportSchema
>;

export class WorkflowDefinitionValidationError extends Error {
  override readonly name = "WorkflowDefinitionValidationError";
  readonly issues: readonly WorkflowDefinitionIssue[];

  constructor(issues: readonly WorkflowDefinitionIssue[]) {
    super("Workflow definition validation failed");
    this.issues = issues;
  }
}

// --- Secret value rejection ---------------------------------------------------

const SENSITIVE_PAYLOAD_KEYS = new Set([
  "apikey",
  "apisecret",
  "accesstoken",
  "refreshtoken",
  "authtoken",
  "sessiontoken",
  "bearertoken",
  "token",
  "secret",
  "secretkey",
  "clientsecret",
  "password",
  "passphrase",
  "privatekey",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "setcookie",
]);

function normalizedPayloadKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function isSensitivePayloadKey(key: string): boolean {
  const normalized = normalizedPayloadKey(key);
  if (SENSITIVE_PAYLOAD_KEYS.has(normalized)) return true;
  for (const suffix of ["id", "ref"]) {
    if (
      normalized.endsWith(suffix) &&
      SENSITIVE_PAYLOAD_KEYS.has(normalized.slice(0, -suffix.length))
    ) {
      return false;
    }
  }
  for (const suffix of ["value", "material", "payload"]) {
    if (
      normalized.endsWith(suffix) &&
      SENSITIVE_PAYLOAD_KEYS.has(normalized.slice(0, -suffix.length))
    ) {
      return true;
    }
  }
  return false;
}

function collectSensitivePayloadIssues(
  value: unknown,
  path: (string | number)[],
  issues: WorkflowDefinitionIssue[],
  ancestors: WeakSet<object>,
): void {
  if (value === null || typeof value !== "object") return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        collectSensitivePayloadIssues(entry, [...path, index], issues, ancestors);
      });
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      const entryPath = [...path, key];
      if (isSensitivePayloadKey(key)) {
        issues.push({
          code: "sensitive_field",
          path: entryPath,
          message: "Sensitive values are not allowed in a workflow definition",
        });
      } else {
        collectSensitivePayloadIssues(entry, entryPath, issues, ancestors);
      }
    }
  } finally {
    ancestors.delete(value);
  }
}

function safeIssuePath(path: readonly PropertyKey[]): (string | number)[] {
  return path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment));
}

function safeZodMessage(code: string): string {
  switch (code) {
    case "invalid_type":
      return "A required field is missing or has the wrong type";
    case "too_big":
      return "A field exceeds its allowed size";
    case "too_small":
      return "A field is below its allowed size";
    default:
      return "A workflow definition value failed validation";
  }
}

function zodIssues(error: z.ZodError): WorkflowDefinitionIssue[] {
  return error.issues.flatMap((issue): WorkflowDefinitionIssue[] => {
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({
        code: "unknown_key",
        path: [...safeIssuePath(issue.path), String(key)],
        message: "Unknown workflow definition field",
      }));
    }
    return [
      {
        code: issue.code === "custom" ? (issue.message ?? "custom") : issue.code,
        path: safeIssuePath(issue.path),
        message: safeZodMessage(issue.code),
      },
    ];
  });
}

export function parseWorkflowDefinition(input: unknown): WorkflowDefinitionV1 {
  const sensitiveIssues: WorkflowDefinitionIssue[] = [];
  collectSensitivePayloadIssues(input, [], sensitiveIssues, new WeakSet());
  if (sensitiveIssues.length > 0) throw new WorkflowDefinitionValidationError(sensitiveIssues);

  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const schemaVersion = (input as Record<string, unknown>).schemaVersion;
    if (schemaVersion !== undefined && schemaVersion !== WORKFLOW_DEFINITION_SCHEMA_VERSION) {
      throw new WorkflowDefinitionValidationError([
        {
          code: "unsupported_schema_version",
          path: ["schemaVersion"],
          message: "Unsupported workflow definition schema version",
        },
      ]);
    }
  }

  const result = WorkflowDefinitionV1Schema.safeParse(input);
  if (!result.success) throw new WorkflowDefinitionValidationError(zodIssues(result.error));
  return result.data;
}

// --- Semantic graph validation -------------------------------------------------

function report(issues: WorkflowDefinitionIssue[]): WorkflowDefinitionValidationReport {
  return { status: issues.length > 0 ? "blocked" : "ok", issues };
}

export function validateWorkflowDefinition(input: unknown): WorkflowDefinitionValidationReport {
  let definition: WorkflowDefinitionV1;
  try {
    definition = parseWorkflowDefinition(input);
  } catch (error) {
    if (error instanceof WorkflowDefinitionValidationError) {
      return report([...error.issues]);
    }
    throw error;
  }

  const nodeKeys = new Set(definition.nodes.map((node) => node.nodeKey));
  const outgoing = new Map<string, WorkflowEdge[]>();
  const incoming = new Map<string, WorkflowEdge[]>();
  for (const key of nodeKeys) {
    outgoing.set(key, []);
    incoming.set(key, []);
  }
  for (const edge of definition.edges) {
    outgoing.get(edge.source)!.push(edge);
    incoming.get(edge.target)!.push(edge);
  }

  const issues: WorkflowDefinitionIssue[] = [];

  for (const [index, node] of definition.nodes.entries()) {
    if (EXECUTABLE_NODE_TYPES.has(node.type)) continue;
    issues.push({
      code: "unsupported_node_type",
      path: ["nodes", index, "type"],
      message: `Workflow node type ${node.type} is not available in this phase`,
    });
  }

  for (const [index, node] of definition.nodes.entries()) {
    if (node.type !== "approval") continue;
    if (workflowApprovalNodeRisk(node.config) !== null) continue;
    issues.push({
      code: "approval_risk",
      path: ["nodes", index, "config", "riskLevel"],
      message: "Approval risk level is not recognized",
    });
  }

  // Isolated nodes participate in no edge at all.
  for (const [index, node] of definition.nodes.entries()) {
    if (outgoing.get(node.nodeKey)!.length === 0 && incoming.get(node.nodeKey)!.length === 0) {
      issues.push({
        code: "isolated_node",
        path: ["nodes", index, "nodeKey"],
        message: "A workflow node must connect to at least one other node",
      });
    }
  }

  // Cycle detection via DFS coloring (white = unvisited, gray = visiting, black = done).
  const color = new Map<string, "white" | "gray" | "black">();
  for (const key of nodeKeys) color.set(key, "white");
  const cycleStack: string[] = [];
  const dfs = (key: string): boolean => {
    color.set(key, "gray");
    cycleStack.push(key);
    for (const edge of outgoing.get(key)!) {
      const next = edge.target;
      const state = color.get(next);
      if (state === "gray") {
        issues.push({
          code: "graph_cycle",
          path: ["nodes", definition.nodes.findIndex((node) => node.nodeKey === next), "nodeKey"],
          message: "The workflow graph contains a cycle",
        });
        return true;
      }
      if (state === "white" && dfs(next)) return true;
    }
    cycleStack.pop();
    color.set(key, "black");
    return false;
  };
  for (const key of nodeKeys) {
    if (color.get(key) === "white" && dfs(key)) break;
  }

  // Reachability: every node must be reachable from a root (in-degree 0).
  const roots = definition.nodes.filter((node) => incoming.get(node.nodeKey)!.length === 0);
  const reached = new Set<string>();
  const queue = [...roots.map((node) => node.nodeKey)];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (reached.has(current)) continue;
    reached.add(current);
    for (const edge of outgoing.get(current)!) {
      if (!reached.has(edge.target)) queue.push(edge.target);
    }
  }
  for (const [index, node] of definition.nodes.entries()) {
    if (!reached.has(node.nodeKey)) {
      issues.push({
        code: "unreachable_node",
        path: ["nodes", index, "nodeKey"],
        message: "A workflow node is not reachable from any starting node",
      });
    }
  }

  // Depth: longest path (in edges) from any root must not exceed the limit.
  if (roots.length > 0 && issues.length === 0) {
    const depth = new Map<string, number>();
    for (const key of nodeKeys) depth.set(key, 0);
    // Topological order over reachable nodes (Kahn's algorithm) to compute longest path.
    const indegree = new Map<string, number>();
    for (const key of nodeKeys) indegree.set(key, incoming.get(key)!.length);
    const topoQueue = [...roots.map((node) => node.nodeKey)];
    let processed = 0;
    while (topoQueue.length > 0) {
      const current = topoQueue.shift()!;
      processed += 1;
      for (const edge of outgoing.get(current)!) {
        const next = edge.target;
        depth.set(next, Math.max(depth.get(next)!, depth.get(current)! + 1));
        indegree.set(next, indegree.get(next)! - 1);
        if (indegree.get(next) === 0) topoQueue.push(next);
      }
    }
    if (processed === reached.size) {
      const longest = Math.max(...[...depth.values()]);
      if (longest > WORKFLOW_MAX_DEPTH) {
        issues.push({
          code: "graph_too_deep",
          path: ["nodes"],
          message: `The workflow graph exceeds the maximum depth of ${WORKFLOW_MAX_DEPTH}`,
        });
      }
    }
  }

  return report(issues);
}

// --- Canonicalization ---------------------------------------------------------

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalizeWorkflowDefinition(
  definition: WorkflowDefinitionV1,
): WorkflowDefinitionV1 {
  const parsed = parseWorkflowDefinition(definition);
  const nodes = [...parsed.nodes]
    .map(({ ui: _ui, ...rest }) => rest)
    .sort((left, right) => compareStrings(left.nodeKey, right.nodeKey));
  const edges = [...parsed.edges].sort((left, right) => {
    const bySource = compareStrings(left.source, right.source);
    if (bySource !== 0) return bySource;
    const byTarget = compareStrings(left.target, right.target);
    if (byTarget !== 0) return byTarget;
    return compareStrings(left.when ?? "", right.when ?? "");
  });
  return { ...parsed, nodes, edges };
}
