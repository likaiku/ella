import type { AgentUsage } from "@ella/adapter-kit";

/**
 * A production run always carries a fuse. Each value is a per-turn ceiling; an explicit `0`
 * turns that one dimension off for deployments that need it, but an unset value never means
 * unlimited.
 */
export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 120;
export const DEFAULT_MAX_MODEL_CALLS_PER_TURN = 100;
export const DEFAULT_MAX_INPUT_TOKENS_PER_TURN = 5_000_000;
export const DEFAULT_MAX_OUTPUT_TOKENS_PER_TURN = 500_000;
export const DEFAULT_MAX_TURN_DURATION_MS = 60 * 60 * 1000;
export const DEFAULT_MAX_SANDBOX_COMMANDS_PER_RUN = 200;
export const DEFAULT_MAX_SANDBOX_MS_PER_RUN = 30 * 60 * 1000;

export type RunBudgetReason =
  | "TOOL_BUDGET_EXCEEDED"
  | "MODEL_BUDGET_EXCEEDED"
  | "TOKEN_BUDGET_EXCEEDED"
  | "DURATION_BUDGET_EXCEEDED"
  | "SANDBOX_BUDGET_EXCEEDED";

export interface RunBudgetLimits {
  toolCalls: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  sandboxCommands: number;
  sandboxMs: number;
}

export interface RunBudgetState {
  limits: RunBudgetLimits;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  sandboxCommands: number;
  sandboxMs: number;
  /** Wall-clock start of this turn's execution; a resumed turn starts earlier by its saved elapsed. */
  startedAt: number;
  exhausted?: { reason: RunBudgetReason; limit: number };
}

/** Counters a checkpoint carries so a pause, retry, or another worker cannot reset them. */
export interface SavedRunBudget {
  toolCalls?: number;
  modelCalls?: number;
  inputTokens?: number;
  outputTokens?: number;
  elapsedMs?: number;
  sandboxCommands?: number;
  sandboxMs?: number;
}

function readLimit(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new Error(
      `${name} must be a whole number of 0 or more (0 disables that budget), got "${raw}"`,
    );
  return Number(raw);
}

/** Optional self-host fuse. Unset or empty uses a non-zero default; 0 means unlimited. */
export function maxToolCallsPerTurn(env: NodeJS.ProcessEnv = process.env): number {
  return readLimit(env, "MAX_TOOL_CALLS_PER_TURN", DEFAULT_MAX_TOOL_CALLS_PER_TURN);
}

export function runBudgetLimits(env: NodeJS.ProcessEnv = process.env): RunBudgetLimits {
  return {
    toolCalls: maxToolCallsPerTurn(env),
    modelCalls: readLimit(env, "MAX_MODEL_CALLS_PER_TURN", DEFAULT_MAX_MODEL_CALLS_PER_TURN),
    inputTokens: readLimit(env, "MAX_INPUT_TOKENS_PER_TURN", DEFAULT_MAX_INPUT_TOKENS_PER_TURN),
    outputTokens: readLimit(env, "MAX_OUTPUT_TOKENS_PER_TURN", DEFAULT_MAX_OUTPUT_TOKENS_PER_TURN),
    durationMs: readLimit(env, "MAX_TURN_DURATION_MS", DEFAULT_MAX_TURN_DURATION_MS),
    sandboxCommands: readLimit(
      env,
      "MAX_SANDBOX_COMMANDS_PER_RUN",
      DEFAULT_MAX_SANDBOX_COMMANDS_PER_RUN,
    ),
    sandboxMs: readLimit(env, "MAX_SANDBOX_MS_PER_RUN", DEFAULT_MAX_SANDBOX_MS_PER_RUN),
  };
}

export function newRunBudget(
  saved: SavedRunBudget = {},
  limits: RunBudgetLimits = runBudgetLimits(),
  now: number = Date.now(),
): RunBudgetState {
  const elapsedMs = Math.max(0, saved.elapsedMs ?? 0);
  return {
    limits,
    modelCalls: Math.max(0, saved.modelCalls ?? 0),
    inputTokens: Math.max(0, saved.inputTokens ?? 0),
    outputTokens: Math.max(0, saved.outputTokens ?? 0),
    sandboxCommands: Math.max(0, saved.sandboxCommands ?? 0),
    sandboxMs: Math.max(0, saved.sandboxMs ?? 0),
    startedAt: now - elapsedMs,
  };
}

export function elapsedMs(state: RunBudgetState, now: number = Date.now()): number {
  return Math.max(0, now - state.startedAt);
}

/**
 * Account one model request before it starts. Returns the reason when the run must stop, so the
 * caller can end the turn instead of sending the request.
 */
export function admitModelCall(
  state: RunBudgetState,
  now: number = Date.now(),
): RunBudgetReason | undefined {
  if (state.exhausted) return state.exhausted.reason;
  if (state.limits.durationMs > 0 && elapsedMs(state, now) >= state.limits.durationMs) {
    state.exhausted = { reason: "DURATION_BUDGET_EXCEEDED", limit: state.limits.durationMs };
    return state.exhausted.reason;
  }
  if (state.limits.modelCalls > 0 && state.modelCalls >= state.limits.modelCalls) {
    state.exhausted = { reason: "MODEL_BUDGET_EXCEEDED", limit: state.limits.modelCalls };
    return state.exhausted.reason;
  }
  state.modelCalls += 1;
  return undefined;
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Account one completed model call. Null usage means unavailable, not free. */
export function recordModelUsage(
  state: RunBudgetState,
  usage: Pick<AgentUsage, "inputTokens" | "outputTokens">,
): RunBudgetReason | undefined {
  if (state.exhausted) return state.exhausted.reason;
  state.inputTokens += nonNegative(usage.inputTokens);
  state.outputTokens += nonNegative(usage.outputTokens);
  if (state.limits.inputTokens > 0 && state.inputTokens > state.limits.inputTokens)
    return exhaust(state, "TOKEN_BUDGET_EXCEEDED", state.limits.inputTokens);
  if (state.limits.outputTokens > 0 && state.outputTokens > state.limits.outputTokens)
    return exhaust(state, "TOKEN_BUDGET_EXCEEDED", state.limits.outputTokens);
  return undefined;
}

export function exhaust(
  state: RunBudgetState,
  reason: RunBudgetReason,
  limit: number,
): RunBudgetReason {
  state.exhausted ??= { reason, limit };
  return state.exhausted.reason;
}

/** Account one sandbox command after it finishes; the next model or tool step stops the turn. */
export function recordSandboxUsage(
  state: RunBudgetState,
  durationMs: number,
): RunBudgetReason | undefined {
  if (state.exhausted) return state.exhausted.reason;
  state.sandboxCommands += 1;
  state.sandboxMs += nonNegative(durationMs);
  if (state.limits.sandboxCommands > 0 && state.sandboxCommands > state.limits.sandboxCommands)
    return exhaust(state, "SANDBOX_BUDGET_EXCEEDED", state.limits.sandboxCommands);
  if (state.limits.sandboxMs > 0 && state.sandboxMs >= state.limits.sandboxMs)
    return exhaust(state, "SANDBOX_BUDGET_EXCEEDED", state.limits.sandboxMs);
  return undefined;
}

export function runBudgetExceeded(state: RunBudgetState): boolean {
  return state.exhausted !== undefined;
}

/** Readable final reply. The tool message keeps its existing wording for compatibility. */
export function runBudgetExceededMessage(reason: RunBudgetReason, limit: number): string {
  if (reason === "TOOL_BUDGET_EXCEEDED")
    return `I stopped after reaching the limit of ${limit} tool calls in this turn. Send another message to continue.`;
  if (reason === "MODEL_BUDGET_EXCEEDED")
    return `I stopped after reaching the limit of ${limit} model calls for this run. Send another message to continue.`;
  if (reason === "TOKEN_BUDGET_EXCEEDED")
    return `I stopped after reaching this run's token limit of ${limit}. Send another message to continue.`;
  if (reason === "SANDBOX_BUDGET_EXCEEDED")
    return `I stopped after reaching this run's sandbox limit of ${limit}. Send another message to continue.`;
  return "I stopped because this run reached its time limit. Send another message to continue.";
}

/** A stable code for Activity, logs, and tests, without changing the event protocol. */
export function runBudgetExceededProgress(reason: RunBudgetReason): string {
  return `Stopped: ${reason}.`;
}
