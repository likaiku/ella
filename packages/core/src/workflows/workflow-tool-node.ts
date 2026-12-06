import type { WorkflowToolAction } from "@ella/contracts";
import { findSensitivePayloadKey } from "@ella/contracts";
import { WorkflowExecutionError } from "./workflow-execution.js";
import type { WorkflowJsonLiteral, WorkflowPathReader } from "./workflow-expressions.js";
import { applyWorkflowArgumentMapping } from "./workflow-expressions.js";

const SENSITIVE_TOOL =
  /password|secret|token|api[-_]?key|credential|authorization|private[-_]?key/i;

export type WorkflowToolPlan =
  | { externalEffect: false; outcome: "denied"; code: "workflow.tool.denied" }
  | { externalEffect: false; outcome: "invalid"; code: "workflow.tool.invalid" }
  | { externalEffect: false; outcome: "ready"; action: WorkflowToolAction };

/**
 * A tool node does not call a connector. It either refuses, or names one action for the
 * selected bot's run to execute through the normal tool gate.
 */
export function planWorkflowToolNode(input: {
  toolName: string;
  botId: string;
  actorIsMember: boolean;
  runtimeInput: unknown;
  mapping: unknown;
  executionId: string;
  readPathValue?: WorkflowPathReader;
}): WorkflowToolPlan {
  if (!input.actorIsMember || SENSITIVE_TOOL.test(input.toolName)) {
    return { externalEffect: false, outcome: "denied", code: "workflow.tool.denied" };
  }
  if (!input.botId || !input.toolName || !input.executionId) {
    return { externalEffect: false, outcome: "invalid", code: "workflow.tool.invalid" };
  }
  try {
    const arguments_ = toolArguments(input.runtimeInput, input.mapping, input.readPathValue);
    const action: WorkflowToolAction = {
      kind: "workflow.tool",
      botId: input.botId,
      toolName: input.toolName,
      arguments: arguments_,
      executionId: input.executionId,
    };
    if (findSensitivePayloadKey(action)) {
      return { externalEffect: false, outcome: "invalid", code: "workflow.tool.invalid" };
    }
    return { externalEffect: false, outcome: "ready", action };
  } catch (error) {
    if (error instanceof WorkflowExecutionError) {
      return { externalEffect: false, outcome: "invalid", code: "workflow.tool.invalid" };
    }
    throw error;
  }
}

function toolArguments(
  runtimeInput: unknown,
  mapping: unknown,
  readPathValue?: WorkflowPathReader,
): Record<string, unknown> {
  const mapped = literalMapping(mapping);
  if (mapped) {
    const input = objectInput(runtimeInput);
    return applyWorkflowArgumentMapping(mapped, input ?? {}, readPathValue);
  }
  if (runtimeInput == null) return {};
  return objectInput(runtimeInput) ?? rejectedArguments();
}

function rejectedArguments(): never {
  throw new WorkflowExecutionError(
    "BAD_REQUEST",
    "Workflow tool arguments are missing or invalid",
    "workflow.tool.invalid",
  );
}

function objectInput(value: unknown): Record<string, unknown> | undefined {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) rejectedArguments();
  return value as Record<string, unknown>;
}

function literalMapping(mapping: unknown): Record<string, WorkflowJsonLiteral> | undefined {
  if (mapping == null) return undefined;
  if (typeof mapping !== "object" || Array.isArray(mapping)) rejectedArguments();
  const entries = Object.entries(mapping);
  if (entries.length === 0) return undefined;
  const set: Record<string, WorkflowJsonLiteral> = {};
  for (const [key, value] of entries) {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      set[key] = value;
    } else {
      rejectedArguments();
    }
  }
  return set;
}
