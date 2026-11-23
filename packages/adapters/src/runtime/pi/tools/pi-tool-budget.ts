import type { RunBudgetState, SavedRunBudget } from "./pi-run-budget.js";
import { newRunBudget, runBudgetExceededMessage, runBudgetLimits } from "./pi-run-budget.js";

export interface ToolCallBudget {
  count: number;
  exceeded: boolean;
  limit: number;
  inFlight: number;
  /** Model, token, and duration counters that share this run's lifecycle. */
  run: RunBudgetState;
}

/** The parts of the tool host a budget decision needs; keeps this module free of runtime imports. */
export interface ToolBudgetHost {
  toolCallBudget: ToolCallBudget;
  queue: { push(event: { type: "progress"; text: string }): void };
  abortTurn(): void;
}

// Optional fuse kept in memory across a pause; a turn resumed elsewhere starts from its saved count.
const toolCallBudgetsByRun = new Map<string, ToolCallBudget>();

export function toolCallBudgetFor(
  runId: string,
  saved: number | SavedRunBudget = 0,
): ToolCallBudget {
  const savedBudget: SavedRunBudget = typeof saved === "number" ? { toolCalls: saved } : saved;
  const limits = runBudgetLimits();
  const existing = toolCallBudgetsByRun.get(runId);
  if (existing) {
    existing.inFlight = 0;
    existing.limit = limits.toolCalls;
    existing.run.limits = limits;
    existing.count = Math.max(existing.count, savedBudget.toolCalls ?? 0);
    existing.run.modelCalls = Math.max(existing.run.modelCalls, savedBudget.modelCalls ?? 0);
    existing.run.inputTokens = Math.max(existing.run.inputTokens, savedBudget.inputTokens ?? 0);
    existing.run.outputTokens = Math.max(existing.run.outputTokens, savedBudget.outputTokens ?? 0);
    existing.run.sandboxCommands = Math.max(
      existing.run.sandboxCommands,
      savedBudget.sandboxCommands ?? 0,
    );
    existing.run.sandboxMs = Math.max(existing.run.sandboxMs, savedBudget.sandboxMs ?? 0);
    existing.run.startedAt = Math.min(
      existing.run.startedAt,
      Date.now() - Math.max(0, savedBudget.elapsedMs ?? 0),
    );
    return existing;
  }
  const budget: ToolCallBudget = {
    count: Math.max(0, savedBudget.toolCalls ?? 0),
    exceeded: false,
    limit: limits.toolCalls,
    inFlight: 0,
    run: newRunBudget(savedBudget, limits),
  };
  if (budget.limit > 0 || budget.run.limits.modelCalls > 0) toolCallBudgetsByRun.set(runId, budget);
  return budget;
}

export function releaseToolCallBudget(runId: string, keepForResume: boolean) {
  if (!keepForResume) toolCallBudgetsByRun.delete(runId);
}

function maybeAbortToolCallBudget(host: ToolBudgetHost) {
  const budget = host.toolCallBudget;
  if ((budget.exceeded || budget.run.exhausted) && budget.inFlight === 0) {
    host.abortTurn();
  }
}

export function beginToolCall(host: ToolBudgetHost): boolean {
  const budget = host.toolCallBudget;
  if (budget.run.exhausted) {
    maybeAbortToolCallBudget(host);
    return false;
  }
  if (budget.limit <= 0) {
    budget.count += 1;
    return true;
  }
  if (budget.exceeded) {
    maybeAbortToolCallBudget(host);
    return false;
  }
  budget.count += 1;
  if (budget.count <= budget.limit) {
    budget.inFlight += 1;
    return true;
  }
  if (!budget.exceeded) {
    budget.exceeded = true;
    budget.run.exhausted ??= { reason: "TOOL_BUDGET_EXCEEDED", limit: budget.limit };
    host.queue.push({
      type: "progress",
      text: `Stopped: more than ${budget.limit} tool calls in one turn.`,
    });
  }
  maybeAbortToolCallBudget(host);
  return false;
}

export function endToolCall(host: ToolBudgetHost) {
  host.toolCallBudget.inFlight = Math.max(0, host.toolCallBudget.inFlight - 1);
  maybeAbortToolCallBudget(host);
}

export function toolCallBudgetExceededMessage(limit: number) {
  return runBudgetExceededMessage("TOOL_BUDGET_EXCEEDED", limit);
}
