import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { ComputerModeCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import { buildTurnCheckpoint, checkpointWithFinishedSiblings } from "./pi-runtime-checkpoint.js";
import type { ToolCallBudget } from "./tools/pi-tool-budget.js";

const limits = {
  toolCalls: 120,
  modelCalls: 100,
  inputTokens: 5_000_000,
  outputTokens: 500_000,
  durationMs: 3_600_000,
  sandboxCommands: 200,
  sandboxMs: 1_800_000,
};

function budget(overrides: Partial<ToolCallBudget> = {}): ToolCallBudget {
  return {
    count: 0,
    exceeded: false,
    limit: 120,
    inFlight: 0,
    run: {
      limits,
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      sandboxCommands: 0,
      sandboxMs: 0,
      startedAt: Date.now(),
    },
    ...overrides,
  };
}

function tool(name: string, executionMode?: "sequential"): AgentTool {
  return { name, executionMode } as unknown as AgentTool;
}

function call(id: string, name: string) {
  return { type: "toolCall" as const, id, name, arguments: {} };
}

function toolResult(toolCallId: string, toolName: string): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 1,
  };
}

function input(overrides: Partial<Parameters<typeof buildTurnCheckpoint>[0]> = {}) {
  return {
    messages: [
      fauxAssistantMessage([fauxText("working"), call("call-1", "read_file")]),
    ] as Message[],
    tools: [tool("read_file")],
    restoringCalls: false,
    pendingToolCallId: "call-1",
    budget: budget(),
    provider: "fixture",
    model: "fixture-model",
    systemPrompt: "Be brief.",
    historyMessageIds: ["message-1"],
    ...overrides,
  };
}

describe("buildTurnCheckpoint", () => {
  it("marks a batch sequential when a call's tool must not run beside a sibling", () => {
    const checkpoint = buildTurnCheckpoint(
      input({
        messages: [fauxAssistantMessage([call("call-1", "remember")])] as Message[],
        tools: [tool("remember", "sequential")],
      }),
    );

    expect(checkpoint.executionMode).toBe("sequential");
  });

  it("keeps a batch parallel when no call is sequential and the turn is not replaying", () => {
    expect(buildTurnCheckpoint(input()).executionMode).toBe("parallel");
  });

  it("treats a replaying resume as sequential", () => {
    expect(buildTurnCheckpoint(input({ restoringCalls: true })).executionMode).toBe("sequential");
  });

  it("counts the paused question as already spent on resume", () => {
    const checkpoint = buildTurnCheckpoint(
      input({
        messages: [fauxAssistantMessage([call("call-1", "ask_user")])] as Message[],
        budget: budget({ count: 2 }),
      }),
    );

    expect(checkpoint.toolCallCount).toBe(3);
  });

  it("leaves the count unchanged for a call that runs again after resume", () => {
    const checkpoint = buildTurnCheckpoint(input({ budget: budget({ count: 2 }) }));

    expect(checkpoint.toolCallCount).toBe(2);
  });

  it("omits counters that are zero and carries the ones the turn spent", () => {
    const checkpoint = buildTurnCheckpoint(
      input({
        budget: budget({
          run: {
            ...budget().run,
            modelCalls: 3,
            inputTokens: 1200,
            outputTokens: 40,
            sandboxCommands: 1,
            sandboxMs: 250,
            startedAt: Date.now() - 900,
          },
        }),
      }),
    );

    expect(checkpoint).toMatchObject({
      modelCallCount: 3,
      inputTokens: 1200,
      outputTokens: 40,
      sandboxCommandCount: 1,
      sandboxMs: 250,
    });
    expect(checkpoint.runBudgetElapsedMs).toBeGreaterThanOrEqual(900);
    expect(checkpoint.toolCallCount).toBeUndefined();
  });

  it("passes the mode the turn is in through unchanged", () => {
    const computerMode: ComputerModeCheckpoint = {
      version: 1,
      mode: "computer",
      main: { provider: "fixture", id: "main-model", auth: "api-key" },
      computer: { provider: "fixture", id: "computer-model", auth: "api-key" },
    };

    expect(buildTurnCheckpoint(input({ computerMode })).computerMode).toEqual(computerMode);
  });
});

describe("checkpointWithFinishedSiblings", () => {
  const assistant = fauxAssistantMessage([
    call("call-a", "read_file"),
    call("call-b", "list_files"),
    call("call-c", "ask_user"),
  ]);

  it("adds a finished sibling the transcript does not hold yet", () => {
    const checkpoint = buildTurnCheckpoint(
      input({
        messages: [assistant as AssistantMessage, toolResult("call-a", "read_file")],
        pendingToolCallId: "call-c",
      }),
    );
    const finished = new Map<string, Message>([
      ["call-a", toolResult("call-a", "read_file")],
      ["call-b", toolResult("call-b", "list_files")],
    ]);

    const merged = checkpointWithFinishedSiblings(checkpoint, "call-c", finished);

    expect(merged.messages.map((message) => message.role)).toEqual([
      "assistant",
      "toolResult",
      "toolResult",
    ]);
    expect((merged.messages.at(-1) as ToolResultMessage).toolCallId).toBe("call-b");
  });

  it("never adds a result already in the transcript or the paused call itself", () => {
    const checkpoint = buildTurnCheckpoint(
      input({
        messages: [assistant as AssistantMessage, toolResult("call-a", "read_file")],
        pendingToolCallId: "call-c",
      }),
    );
    const finished = new Map<string, Message>([
      ["call-a", toolResult("call-a", "read_file")],
      ["call-c", toolResult("call-c", "ask_user")],
    ]);

    expect(checkpointWithFinishedSiblings(checkpoint, "call-c", finished).messages).toEqual(
      checkpoint.messages,
    );
  });
});
