import type { WorkflowDefinition, WorkflowDefinitionIssue, WorkflowEdge } from "@ella/contracts";
import { WorkflowExecutionError } from "./workflow-execution.js";

const MAX_CONDITION_DEPTH = 8;
const MAX_STEPS = 256;
const MAX_INPUT_CHARS = 65_536;
const MAX_TRANSFORM_FIELDS = 32;
const TRANSFORM_FIELD = /^[a-z][a-z0-9_]{0,63}$/;
const COMPARISON = new Set(["gt", "gte", "lt", "lte"]);
const ALLOWED = new Set([
  "equals",
  "not_equals",
  "exists",
  "contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "and",
  "or",
  "not",
]);

export type WorkflowConditionExpr = {
  op: string;
  path?: string;
  value?: string | number | boolean | null;
  args?: WorkflowConditionExpr[];
  arg?: WorkflowConditionExpr;
};

export type WorkflowJsonLiteral = string | number | boolean | null;

type StepBudget = { left: number };

function spend(budget: StepBudget): void {
  budget.left -= 1;
  if (budget.left < 0) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow expression exceeded its step budget",
      "workflow.expression.budget",
    );
  }
}

function assertInputSize(input: unknown): void {
  const encoded = JSON.stringify(input);
  if (encoded !== undefined && encoded.length > MAX_INPUT_CHARS) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow node input is too large",
      "workflow.expression.input",
    );
  }
}

export function workflowExpressionPathParts(path: string): string[] {
  if (path.length === 0 || path.length > 200 || /[(){};`]/.test(path) || path.includes("..")) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow expression path is not allowed",
      "workflow.expression.path",
    );
  }
  const parts = path.startsWith("/") ? path.split("/").slice(1) : path.split(".");
  for (const part of parts) {
    if (part === "" || part === "__proto__" || part === "constructor" || part === "prototype") {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow expression path is not allowed",
        "workflow.expression.path",
      );
    }
  }
  return parts;
}

function readPath(input: unknown, path: string): unknown {
  const parts = workflowExpressionPathParts(path);
  let current = input;
  for (const part of parts) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function compareNumbers(op: string, left: unknown, right: unknown): boolean {
  if (typeof left !== "number" || typeof right !== "number") {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow comparison needs numbers",
      "workflow.expression.type",
    );
  }
  if (op === "gt") return left > right;
  if (op === "gte") return left >= right;
  if (op === "lt") return left < right;
  return left <= right;
}

export type WorkflowPathReader = (path: string) => unknown;

function evaluate(
  expr: WorkflowConditionExpr,
  input: unknown,
  depth: number,
  budget: StepBudget,
  readPathValue: WorkflowPathReader,
): boolean {
  spend(budget);
  if (depth > MAX_CONDITION_DEPTH) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow condition is too deep",
      "workflow.expression.depth",
    );
  }
  if (!ALLOWED.has(expr.op)) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow condition operator is not allowed",
      "workflow.expression.operator",
    );
  }
  if (expr.op === "not") {
    if (!expr.arg) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow condition is missing its operand",
        "workflow.expression.operator",
      );
    }
    return !evaluate(expr.arg, input, depth + 1, budget, readPathValue);
  }
  if (expr.op === "and" || expr.op === "or") {
    const args = expr.args ?? [];
    if (args.length === 0) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow condition is missing its operands",
        "workflow.expression.operator",
      );
    }
    if (expr.op === "and") {
      return args.every((child) => evaluate(child, input, depth + 1, budget, readPathValue));
    }
    return args.some((child) => evaluate(child, input, depth + 1, budget, readPathValue));
  }
  if (!expr.path) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow condition is missing a path",
      "workflow.expression.path",
    );
  }
  let actual: unknown;
  if (expr.op === "exists") {
    try {
      actual = readPathValue(expr.path);
    } catch (error) {
      if (error instanceof WorkflowExecutionError && error.code === "workflow.context.missing") {
        return false;
      }
      throw error;
    }
    return actual !== undefined && actual !== null;
  }
  actual = readPathValue(expr.path);
  if (expr.op === "equals") return actual === expr.value;
  if (expr.op === "not_equals") return actual !== expr.value;
  if (expr.op === "contains") {
    if (typeof actual === "string" && typeof expr.value === "string") {
      return actual.includes(expr.value);
    }
    if (Array.isArray(actual)) return actual.includes(expr.value);
    return false;
  }
  if (COMPARISON.has(expr.op)) return compareNumbers(expr.op, actual, expr.value);
  throw new WorkflowExecutionError(
    "BAD_REQUEST",
    "Workflow condition operator is not allowed",
    "workflow.expression.operator",
  );
}

/** Restricted condition language. Unknown operators, eval, and deep trees are rejected. */
export function evaluateWorkflowCondition(
  expr: WorkflowConditionExpr,
  input: unknown,
  readPathValue?: WorkflowPathReader,
): boolean {
  assertInputSize(input);
  return evaluate(
    expr,
    input,
    1,
    { left: MAX_STEPS },
    readPathValue ?? ((path) => readPath(input, path)),
  );
}

const TEMPLATE = /^\{\{\s*([^}]+?)\s*\}\}$/;

function literalFromTemplate(
  value: string,
  input: unknown,
  readPathValue?: WorkflowPathReader,
): WorkflowJsonLiteral | undefined {
  const match = TEMPLATE.exec(value);
  if (!match) {
    if (value.includes("{{") || value.includes("}}")) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow transform templates must be a single path",
        "workflow.transform.template",
      );
    }
    return undefined;
  }
  const path = match[1] ?? "";
  const resolved = readPathValue ? readPathValue(path) : readPath(input, path);
  if (
    resolved === null ||
    typeof resolved === "string" ||
    typeof resolved === "number" ||
    typeof resolved === "boolean"
  ) {
    return resolved;
  }
  throw new WorkflowExecutionError(
    "BAD_REQUEST",
    "Workflow transform path did not resolve to a literal",
    "workflow.transform.type",
  );
}

/** Copies literals and single-path templates onto a new object. It does not run code. */
export function applyWorkflowTransform(
  set: Record<string, WorkflowJsonLiteral>,
  input: unknown,
  readPathValue?: WorkflowPathReader,
): Record<string, WorkflowJsonLiteral> {
  assertInputSize(input);
  const keys = Object.keys(set);
  if (keys.length > 32) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow transform sets too many fields",
      "workflow.transform.size",
    );
  }
  const output: Record<string, WorkflowJsonLiteral> = {};
  for (const key of keys) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow transform field name is not allowed",
        "workflow.transform.field",
      );
    }
    const value = set[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      output[key] = value;
      continue;
    }
    const resolved = literalFromTemplate(value, input, readPathValue);
    output[key] = resolved === undefined ? value : resolved;
  }
  return output;
}

function expressionIssue(path: Array<string | number>, error: unknown): WorkflowDefinitionIssue {
  if (error instanceof WorkflowExecutionError) {
    return {
      code: error.code ?? "workflow.expression.invalid",
      path,
      message: error.message,
    };
  }
  return {
    code: "workflow.expression.invalid",
    path,
    message: "Workflow expression is not a valid definition",
  };
}

function validateConditionDefinition(
  value: unknown,
  path: Array<string | number>,
  depth = 1,
): WorkflowDefinitionIssue[] {
  if (depth > MAX_CONDITION_DEPTH) {
    return [
      expressionIssue(
        path,
        new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow condition is too deep",
          "workflow.expression.depth",
        ),
      ),
    ];
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [
      {
        code: "workflow.expression.invalid",
        path,
        message: "Workflow condition must be an expression object",
      },
    ];
  }
  const expr = value as Record<string, unknown>;
  if (typeof expr.op !== "string" || !ALLOWED.has(expr.op)) {
    return [
      expressionIssue(
        path,
        new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow condition operator is not allowed",
          "workflow.expression.operator",
        ),
      ),
    ];
  }
  if (expr.op === "not") {
    return expr.arg === undefined
      ? [
          expressionIssue(
            path,
            new WorkflowExecutionError(
              "BAD_REQUEST",
              "Workflow condition is missing its operand",
              "workflow.expression.operator",
            ),
          ),
        ]
      : validateConditionDefinition(expr.arg, [...path, "arg"], depth + 1);
  }
  if (expr.op === "and" || expr.op === "or") {
    if (!Array.isArray(expr.args) || expr.args.length === 0) {
      return [
        expressionIssue(
          path,
          new WorkflowExecutionError(
            "BAD_REQUEST",
            "Workflow condition is missing its operands",
            "workflow.expression.operator",
          ),
        ),
      ];
    }
    return expr.args.flatMap((arg, index) =>
      validateConditionDefinition(arg, [...path, "args", index], depth + 1),
    );
  }
  if (typeof expr.path !== "string") {
    return [
      expressionIssue(
        path,
        new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow condition is missing a path",
          "workflow.expression.path",
        ),
      ),
    ];
  }
  try {
    workflowExpressionPathParts(expr.path);
  } catch (error) {
    return [expressionIssue(path, error)];
  }
  if (COMPARISON.has(expr.op) && (typeof expr.value !== "number" || !Number.isFinite(expr.value))) {
    return [
      expressionIssue(
        path,
        new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow comparison needs numbers",
          "workflow.expression.type",
        ),
      ),
    ];
  }
  return [];
}

export function validateWorkflowMappingDefinition(
  value: unknown,
  path: Array<string | number>,
): WorkflowDefinitionIssue[] {
  return validateTransformDefinition(value, path);
}

function validateTransformDefinition(
  value: unknown,
  path: Array<string | number>,
): WorkflowDefinitionIssue[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [
      {
        code: "workflow.transform.invalid",
        path,
        message: "Workflow transform set must be an object",
      },
    ];
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_TRANSFORM_FIELDS) {
    return [
      expressionIssue(
        path,
        new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow transform sets too many fields",
          "workflow.transform.size",
        ),
      ),
    ];
  }
  const issues: WorkflowDefinitionIssue[] = [];
  for (const [key, fieldValue] of entries) {
    const fieldPath = [...path, key];
    if (!TRANSFORM_FIELD.test(key)) {
      issues.push(
        expressionIssue(
          fieldPath,
          new WorkflowExecutionError(
            "BAD_REQUEST",
            "Workflow transform field name is not allowed",
            "workflow.transform.field",
          ),
        ),
      );
      continue;
    }
    if (
      fieldValue === null ||
      typeof fieldValue === "number" ||
      typeof fieldValue === "boolean" ||
      (typeof fieldValue === "string" && !fieldValue.includes("{{"))
    ) {
      continue;
    }
    if (typeof fieldValue !== "string") {
      issues.push({
        code: "workflow.transform.type",
        path: fieldPath,
        message: "Workflow transform values must be literals or single-path templates",
      });
      continue;
    }
    try {
      const match = TEMPLATE.exec(fieldValue);
      if (!match) {
        if (fieldValue.includes("{{") || fieldValue.includes("}}")) {
          throw new WorkflowExecutionError(
            "BAD_REQUEST",
            "Workflow transform templates must be a single path",
            "workflow.transform.template",
          );
        }
      } else {
        workflowExpressionPathParts(match[1] ?? "");
      }
    } catch (error) {
      issues.push(expressionIssue(fieldPath, error));
    }
  }
  return issues;
}

/** Static counterpart to the runtime expression checks; it needs no example input. */
export function validateWorkflowNodeExpressions(
  definition: WorkflowDefinition,
): WorkflowDefinitionIssue[] {
  const issues: WorkflowDefinitionIssue[] = [];
  definition.nodes.forEach((node, index) => {
    const path = ["nodes", index, "config"];
    if (node.type === "condition") {
      if (node.config.when === undefined) {
        issues.push({
          code: "workflow.expression.invalid",
          path: [...path, "when"],
          message: "Workflow condition is missing its expression",
        });
      } else {
        issues.push(...validateConditionDefinition(node.config.when, [...path, "when"]));
      }
    } else if (node.type === "transform") {
      if (node.config.set === undefined) {
        issues.push({
          code: "workflow.transform.invalid",
          path: [...path, "set"],
          message: "Workflow transform is missing its set object",
        });
      } else {
        issues.push(...validateTransformDefinition(node.config.set, [...path, "set"]));
      }
    }
  });
  return issues;
}

const ARGUMENT_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Tool arguments use the transform's literal and `{{ path }}` mapping, with tool argument names. */
export function applyWorkflowArgumentMapping(
  set: Record<string, WorkflowJsonLiteral>,
  input: unknown,
  readPathValue?: WorkflowPathReader,
): Record<string, WorkflowJsonLiteral> {
  assertInputSize(input);
  const keys = Object.keys(set);
  if (keys.length > 32) {
    throw new WorkflowExecutionError(
      "BAD_REQUEST",
      "Workflow tool arguments set too many fields",
      "workflow.tool.invalid",
    );
  }
  const output: Record<string, WorkflowJsonLiteral> = {};
  for (const key of keys) {
    if (!ARGUMENT_KEY.test(key)) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow tool argument name is not allowed",
        "workflow.tool.invalid",
      );
    }
    const value = set[key];
    if (value === undefined) {
      throw new WorkflowExecutionError(
        "BAD_REQUEST",
        "Workflow tool argument is missing",
        "workflow.tool.invalid",
      );
    }
    let mapped: WorkflowJsonLiteral;
    try {
      if (typeof value !== "string") {
        mapped = value;
      } else {
        const resolved = literalFromTemplate(value, input, readPathValue);
        mapped = resolved === undefined ? value : resolved;
      }
    } catch (error) {
      if (readPathValue) throw error;
      if (error instanceof WorkflowExecutionError) {
        throw new WorkflowExecutionError(
          "BAD_REQUEST",
          "Workflow tool argument is missing or invalid",
          "workflow.tool.invalid",
          { cause: error },
        );
      }
      throw error;
    }
    output[key] = mapped;
  }
  return output;
}

function edgeTaken(when: string | undefined, matched: boolean): boolean {
  if (when === undefined) return true;
  if (when === "true") return matched;
  if (when === "false") return !matched;
  return false;
}

function edgeId(edge: WorkflowEdge): string {
  return `${edge.source}\u0000${edge.target}\u0000${edge.when ?? ""}`;
}

/**
 * Nodes that can only be reached through condition edges the result did not take.
 * Unconditional edges stay open. Join nodes with any live inbound edge stay pending.
 */
export function nodesToSkipAfterCondition(
  definition: WorkflowDefinition,
  conditionKey: string,
  matched: boolean,
): string[] {
  const inactive = new Set<string>();
  for (const edge of definition.edges) {
    if (edge.source === conditionKey && !edgeTaken(edge.when, matched)) inactive.add(edgeId(edge));
  }
  const incoming = new Map<string, WorkflowEdge[]>();
  for (const node of definition.nodes) incoming.set(node.nodeKey, []);
  for (const edge of definition.edges) incoming.get(edge.target)?.push(edge);

  const skipped = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of definition.nodes) {
      if (node.nodeKey === conditionKey || skipped.has(node.nodeKey)) continue;
      const edges = incoming.get(node.nodeKey) ?? [];
      if (edges.length === 0) continue;
      const blocked = edges.every((edge) => skipped.has(edge.source) || inactive.has(edgeId(edge)));
      if (blocked) {
        skipped.add(node.nodeKey);
        changed = true;
      }
    }
  }
  return [...skipped].sort();
}

/** A delay node stays running until its stored instant. The existing schedule job is the timer. */
export function workflowDelayIsDue(scheduledAt: Date, now: Date): boolean {
  return scheduledAt.getTime() <= now.getTime();
}

export type WorkflowDelayWake =
  | { action: "wait" }
  | { action: "finish"; status: "succeeded" | "timed_out" };

/**
 * Keeps the first ready instant across redelivery. The schedule job wakes at that
 * instant, or at the attempt timeout when the delay cannot finish by then.
 */
export function workflowDelaySchedule(input: {
  startedAt: Date;
  delayMs: number;
  persistedReadyAt: Date | null;
  timeoutMs: number | undefined;
}): { readyAt: Date; wakeAt: Date } {
  const readyAt = input.persistedReadyAt ?? new Date(input.startedAt.getTime() + input.delayMs);
  const deadline =
    input.timeoutMs === undefined ? null : new Date(input.startedAt.getTime() + input.timeoutMs);
  const wakeAt = deadline !== null && readyAt.getTime() > deadline.getTime() ? deadline : readyAt;
  return { readyAt, wakeAt };
}

/**
 * An omitted timeout never expires the delay. A configured timeout classifies the
 * wake as timed_out only when the stored ready instant is after the attempt deadline,
 * so a late wake of a delay that could finish on time still succeeds. A missing
 * attempt start does not invent a deadline.
 */
export function planWorkflowDelayWake(input: {
  now: Date;
  readyAt: Date;
  startedAt: Date | null;
  timeoutMs: number | undefined;
}): WorkflowDelayWake {
  const deadline =
    input.timeoutMs === undefined || input.startedAt === null
      ? null
      : input.startedAt.getTime() + input.timeoutMs;
  if (deadline !== null && input.readyAt.getTime() > deadline) {
    if (input.now.getTime() < deadline) return { action: "wait" };
    return { action: "finish", status: "timed_out" };
  }
  if (!workflowDelayIsDue(input.readyAt, input.now)) return { action: "wait" };
  return { action: "finish", status: "succeeded" };
}
