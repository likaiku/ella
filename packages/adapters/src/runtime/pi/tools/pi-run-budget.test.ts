import { describe, expect, it } from "vitest";
import {
  admitModelCall,
  DEFAULT_MAX_INPUT_TOKENS_PER_TURN,
  DEFAULT_MAX_MODEL_CALLS_PER_TURN,
  DEFAULT_MAX_OUTPUT_TOKENS_PER_TURN,
  DEFAULT_MAX_SANDBOX_COMMANDS_PER_RUN,
  DEFAULT_MAX_SANDBOX_MS_PER_RUN,
  DEFAULT_MAX_TOOL_CALLS_PER_TURN,
  DEFAULT_MAX_TURN_DURATION_MS,
  newRunBudget,
  recordModelUsage,
  recordSandboxUsage,
  runBudgetExceededMessage,
  runBudgetExceededProgress,
  runBudgetLimits,
} from "./pi-run-budget.js";

describe("run budget limits", () => {
  it("defaults every dimension to a non-zero fuse", () => {
    expect(runBudgetLimits({})).toEqual({
      toolCalls: DEFAULT_MAX_TOOL_CALLS_PER_TURN,
      modelCalls: DEFAULT_MAX_MODEL_CALLS_PER_TURN,
      inputTokens: DEFAULT_MAX_INPUT_TOKENS_PER_TURN,
      outputTokens: DEFAULT_MAX_OUTPUT_TOKENS_PER_TURN,
      durationMs: DEFAULT_MAX_TURN_DURATION_MS,
      sandboxCommands: DEFAULT_MAX_SANDBOX_COMMANDS_PER_RUN,
      sandboxMs: DEFAULT_MAX_SANDBOX_MS_PER_RUN,
    });
  });

  it("keeps an explicit 0 as unlimited for that dimension", () => {
    expect(
      runBudgetLimits({
        MAX_TOOL_CALLS_PER_TURN: "0",
        MAX_MODEL_CALLS_PER_TURN: "0",
        MAX_INPUT_TOKENS_PER_TURN: "0",
        MAX_OUTPUT_TOKENS_PER_TURN: "0",
        MAX_TURN_DURATION_MS: "0",
        MAX_SANDBOX_COMMANDS_PER_RUN: "0",
        MAX_SANDBOX_MS_PER_RUN: "0",
      }),
    ).toEqual({
      toolCalls: 0,
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
      sandboxCommands: 0,
      sandboxMs: 0,
    });
  });

  it("reads whole numbers and rejects malformed values at startup", () => {
    expect(runBudgetLimits({ MAX_MODEL_CALLS_PER_TURN: " 5 " }).modelCalls).toBe(5);
    for (const bad of ["5x", "-1", "1.5", "1e3"]) {
      expect(() => runBudgetLimits({ MAX_MODEL_CALLS_PER_TURN: bad })).toThrow(
        /MAX_MODEL_CALLS_PER_TURN/,
      );
    }
  });
});

describe("run budget state", () => {
  const limits = {
    toolCalls: 10,
    modelCalls: 2,
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 1_000,
    sandboxCommands: 2,
    sandboxMs: 500,
  };

  it("counts model calls and stops before the call past the limit", () => {
    const state = newRunBudget({}, limits, 0);
    expect(admitModelCall(state, 0)).toBeUndefined();
    expect(admitModelCall(state, 1)).toBeUndefined();
    expect(admitModelCall(state, 2)).toBe("MODEL_BUDGET_EXCEEDED");
    expect(state.modelCalls).toBe(2);
    expect(state.exhausted).toEqual({ reason: "MODEL_BUDGET_EXCEEDED", limit: 2 });
    // Once exhausted, every later admission reports the same reason.
    expect(admitModelCall(state, 3)).toBe("MODEL_BUDGET_EXCEEDED");
  });

  it("stops on the duration budget even when model calls remain", () => {
    const state = newRunBudget({}, limits, 0);
    expect(admitModelCall(state, 999)).toBeUndefined();
    expect(admitModelCall(state, 1_000)).toBe("DURATION_BUDGET_EXCEEDED");
  });

  it("accumulates reported tokens and stops at the input or output ceiling", () => {
    const input = newRunBudget({}, limits, 0);
    expect(recordModelUsage(input, { inputTokens: 60, outputTokens: 10 })).toBeUndefined();
    expect(recordModelUsage(input, { inputTokens: 41, outputTokens: 10 })).toBe(
      "TOKEN_BUDGET_EXCEEDED",
    );
    expect(input.inputTokens).toBe(101);

    const output = newRunBudget({}, { ...limits, inputTokens: 0 }, 0);
    expect(recordModelUsage(output, { inputTokens: 0, outputTokens: 51 })).toBe(
      "TOKEN_BUDGET_EXCEEDED",
    );
  });

  it("treats unavailable usage as unavailable, never negative", () => {
    const state = newRunBudget({}, limits, 0);
    recordModelUsage(state, { inputTokens: null, outputTokens: null });
    expect(state.inputTokens).toBe(0);
    expect(state.outputTokens).toBe(0);
  });

  it("counts sandbox commands and wall time, then stops the next step", () => {
    const commands = newRunBudget({}, limits, 0);
    expect(recordSandboxUsage(commands, 100)).toBeUndefined();
    expect(recordSandboxUsage(commands, 100)).toBeUndefined();
    expect(recordSandboxUsage(commands, 100)).toBe("SANDBOX_BUDGET_EXCEEDED");
    expect(commands.sandboxCommands).toBe(3);
    expect(commands.exhausted).toEqual({ reason: "SANDBOX_BUDGET_EXCEEDED", limit: 2 });

    const duration = newRunBudget({}, { ...limits, sandboxCommands: 0 }, 0);
    expect(recordSandboxUsage(duration, 499)).toBeUndefined();
    expect(recordSandboxUsage(duration, 1)).toBe("SANDBOX_BUDGET_EXCEEDED");
    expect(duration.sandboxMs).toBe(500);
  });

  it("resumes from saved counters and elapsed time", () => {
    const state = newRunBudget(
      {
        modelCalls: 1,
        inputTokens: 40,
        outputTokens: 5,
        elapsedMs: 900,
        sandboxCommands: 1,
        sandboxMs: 400,
      },
      limits,
      10_000,
    );
    expect(state.startedAt).toBe(9_100);
    expect(state.sandboxCommands).toBe(1);
    expect(state.sandboxMs).toBe(400);
    expect(admitModelCall(state, 10_100)).toBe("DURATION_BUDGET_EXCEEDED");
  });

  it("gives a readable reply and a stable reason code", () => {
    expect(runBudgetExceededMessage("TOOL_BUDGET_EXCEEDED", 3)).toContain("limit of 3 tool calls");
    expect(runBudgetExceededMessage("MODEL_BUDGET_EXCEEDED", 4)).toContain(
      "limit of 4 model calls",
    );
    expect(runBudgetExceededMessage("TOKEN_BUDGET_EXCEEDED", 5)).toContain("token limit of 5");
    expect(runBudgetExceededMessage("SANDBOX_BUDGET_EXCEEDED", 7)).toContain("sandbox limit of 7");
    expect(runBudgetExceededMessage("DURATION_BUDGET_EXCEEDED", 6)).toContain("time limit");
    expect(runBudgetExceededProgress("TOKEN_BUDGET_EXCEEDED")).toBe(
      "Stopped: TOKEN_BUDGET_EXCEEDED.",
    );
  });
});
