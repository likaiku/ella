import type {
  WorkflowDefinition,
  WorkflowDefinitionIssue,
  WorkflowNode,
  WorkflowNodeExecutionStatus,
} from "@ella/contracts";
import { WorkflowExecutionError } from "./workflow-execution.js";
import type { WorkflowJsonLiteral } from "./workflow-expressions.js";
import {
  applyWorkflowArgumentMapping,
  validateWorkflowMappingDefinition,
  workflowExpressionPathParts,
} from "./workflow-expressions.js";

export type WorkflowIoPredecessor = {
  nodeKey: string;
  status: WorkflowNodeExecutionStatus;
  output?: unknown;
  currentOrdinal?: number | null;
};

export type WorkflowIoNodeState = {
  output: unknown;
  ordinal: number;
  attemptOrdinal: number;
};

export type WorkflowNodeContext = {
  run: { input: Record<string, unknown> };
  nodes: Record<string, WorkflowIoNodeState>;
  join: {
    policy: "all_success" | "any_success";
    selected: { nodeKey: string; ordinal: number; attemptOrdinal: number } | null;
  };
};

function contextError(code: string, message: string): WorkflowExecutionError {
  return new WorkflowExecutionError("BAD_REQUEST", message, code);
}

export function createWorkflowNodeContext(input: {
  definition: WorkflowDefinition;
  nodeKey: string;
  runInput: unknown;
  predecessors: readonly WorkflowIoPredecessor[];
}): WorkflowNodeContext {
  const incoming = input.definition.edges.filter((edge) => edge.target === input.nodeKey);
  const allowed = new Set(incoming.map((edge) => edge.source));
  const byKey = new Map(input.predecessors.map((row) => [row.nodeKey, row]));
  const order = new Map(input.definition.nodes.map((node, index) => [node.nodeKey, index + 1]));
  const nodes: Record<string, WorkflowIoNodeState> = {};
  const anySuccess = incoming.some((edge) => edge.joinPolicy === "any_success");
  for (const source of allowed) {
    const row = byKey.get(source);
    if (row?.status === "skipped") {
      throw contextError("workflow.context.skipped", "A direct predecessor was skipped");
    }
    if (row?.status !== "succeeded") {
      if (anySuccess) continue;
      throw contextError("workflow.context.not_ready", "A direct predecessor has not succeeded");
    }
    nodes[source] = {
      output: row.output ?? null,
      ordinal: order.get(source) ?? 0,
      attemptOrdinal: row.currentOrdinal ?? 1,
    };
  }
  let selected: WorkflowNodeContext["join"]["selected"] = null;
  if (anySuccess) {
    const first = Object.keys(nodes).sort((a, b) => nodes[a]!.ordinal - nodes[b]!.ordinal)[0];
    if (!first) {
      throw contextError("workflow.context.not_ready", "No predecessor succeeded");
    }
    selected = {
      nodeKey: first,
      ordinal: nodes[first]!.ordinal,
      attemptOrdinal: nodes[first]!.attemptOrdinal,
    };
  }
  return {
    run: { input: objectRunInput(input.runInput) },
    nodes,
    join: { policy: anySuccess ? "any_success" : "all_success", selected },
  };
}

function objectRunInput(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw contextError("workflow.context.input", "Workflow run input must be an object");
  }
  return value as Record<string, unknown>;
}

export function readWorkflowIoPath(context: WorkflowNodeContext, path: string): unknown {
  const parts = workflowExpressionPathParts(path);
  let current: unknown = context;
  for (const part of parts) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, part)) {
      throw contextError(
        "workflow.context.missing",
        `Workflow reference does not resolve: ${path}`,
      );
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function referencedPaths(value: unknown): string[] {
  if (typeof value === "string") {
    return [...value.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)]
      .map((match) => match[1]?.trim() ?? "")
      .filter(Boolean);
  }
  if (Array.isArray(value)) return value.flatMap(referencedPaths);
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(referencedPaths);
  }
  return [];
}

function conditionExpressionPaths(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  const expression = value as { path?: unknown; arg?: unknown; args?: unknown };
  const own = typeof expression.path === "string" ? [expression.path] : [];
  const children = [
    ...(expression.arg === undefined ? [] : [expression.arg]),
    ...(Array.isArray(expression.args) ? expression.args : []),
  ];
  return [...own, ...children.flatMap((child) => conditionExpressionPaths(child))];
}

export function validateWorkflowIoReferences(
  definition: WorkflowDefinition,
): WorkflowDefinitionIssue[] {
  if (definition.ioVersion !== 2) return [];
  const issues: WorkflowDefinitionIssue[] = [];
  const incoming = new Map<string, Set<string>>();
  for (const edge of definition.edges) {
    const sources = incoming.get(edge.target) ?? new Set<string>();
    sources.add(edge.source);
    incoming.set(edge.target, sources);
  }
  definition.nodes.forEach((node, index) => {
    const allowed = incoming.get(node.nodeKey) ?? new Set<string>();
    const incomingEdges = definition.edges.filter((edge) => edge.target === node.nodeKey);
    const anySuccess = incomingEdges.some((edge) => edge.joinPolicy === "any_success");
    const hasJoinMetadata = incomingEdges.length > 1;
    const conditionPaths = conditionExpressionPaths(node.config.when);
    const values: Array<{
      value: unknown;
      path: Array<string | number>;
      output?: boolean;
      condition?: boolean;
    }> = [
      { value: node.config.when, path: ["nodes", index, "config", "when"], condition: true },
      { value: node.config.set, path: ["nodes", index, "config", "set"] },
      { value: node.inputMapping, path: ["nodes", index, "inputMapping"] },
      { value: node.outputMapping, path: ["nodes", index, "outputMapping"], output: true },
    ];
    if (node.outputMapping !== undefined) {
      issues.push(
        ...validateWorkflowMappingDefinition(node.outputMapping, ["nodes", index, "outputMapping"]),
      );
    }
    for (const entry of values) {
      const paths = entry.condition
        ? [...referencedPaths(entry.value), ...conditionPaths]
        : referencedPaths(entry.value);
      for (const path of paths) {
        let parts: string[];
        try {
          parts = workflowExpressionPathParts(path);
        } catch (error) {
          if (error instanceof WorkflowExecutionError) {
            issues.push({
              code: error.code ?? "workflow.context.reference",
              path: entry.path,
              message: error.message,
            });
            continue;
          }
          throw error;
        }
        const validRun =
          !entry.output && parts[0] === "run" && parts[1] === "input" && parts.length === 3;
        const validNode =
          !entry.output &&
          parts[0] === "nodes" &&
          parts.length >= 4 &&
          parts[2] === "output" &&
          allowed.has(parts[1] ?? "");
        const validOutput = entry.output && parts[0] === "output" && parts.length >= 2;
        const validJoin =
          !entry.output &&
          hasJoinMetadata &&
          ((parts.length === 2 && parts[0] === "join" && parts[1] === "policy") ||
            (anySuccess &&
              parts.length === 3 &&
              parts[0] === "join" &&
              parts[1] === "selected" &&
              ["nodeKey", "ordinal", "attemptOrdinal"].includes(parts[2] ?? "")));
        if (!validRun && !validNode && !validOutput && !validJoin) {
          issues.push({
            code: "workflow.context.reference",
            path: entry.path,
            message: entry.output
              ? "Output mapping may reference only output fields"
              : "References may address one flat run-input field or a direct predecessor output",
          });
        }
      }
    }
  });
  return issues;
}

export function projectWorkflowNodeOutput(
  node: Pick<WorkflowNode, "outputMapping">,
  output: unknown,
  ioVersion: 1 | 2 = 2,
): Record<string, unknown> | undefined {
  if (ioVersion !== 2) return undefined;
  if (node.outputMapping === undefined) return undefined;
  if (
    node.outputMapping === null ||
    typeof node.outputMapping !== "object" ||
    Array.isArray(node.outputMapping)
  ) {
    throw contextError("workflow.output.mapping", "Workflow outputMapping must be an object");
  }
  return applyWorkflowArgumentMapping(
    node.outputMapping as Record<string, WorkflowJsonLiteral>,
    {},
    (path) => {
      const parts = workflowExpressionPathParts(path);
      if (parts[0] !== "output" || parts.length < 2) {
        throw contextError(
          "workflow.output.path",
          "Output mapping may reference only output fields",
        );
      }
      return readOutputPath(output, parts.slice(1));
    },
  );
}

function readOutputPath(output: unknown, parts: string[]): unknown {
  let current = output;
  for (const part of parts) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, part)) {
      throw contextError("workflow.context.missing", `Workflow output field is missing: ${part}`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function workflowIoPrompt(
  mapping: WorkflowNode["inputMapping"],
  context: WorkflowNodeContext,
): string | undefined {
  if (!mapping || typeof mapping.prompt !== "string") return undefined;
  const template = mapping.prompt;
  return template.replaceAll(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, path: string) => {
    const value = readWorkflowIoPath(context, path.trim());
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
      return String(value);
    }
    throw contextError("workflow.context.type", "An agent prompt reference must be a literal");
  });
}
