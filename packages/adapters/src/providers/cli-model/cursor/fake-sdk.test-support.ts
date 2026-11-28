import { readdir, stat } from "node:fs/promises";
import { deferred } from "@ella/core/test-async";
import type { Mock } from "vitest";
import { vi } from "vitest";

interface SdkMockShape {
  authStatus: Mock;
  modelsList: Mock;
  create: Mock;
}

interface FakeOptions {
  model: { id: string };
  tools: string[];
  systemPrompt: string;
  local: { cwd: string; settingSources: string[]; customTools?: Record<string, unknown> };
  apiKey?: string;
  mcpServers?: Record<string, unknown>;
  agents?: Record<string, unknown>;
  cloud?: unknown;
  env?: unknown;
  envVars?: unknown;
}

interface FakeRun {
  id: string;
  status: string;
  cancel: Mock;
  stream: () => AsyncGenerator<unknown, void>;
  wait: Mock;
}

interface FakeSdk {
  send: Mock<
    (
      message: string,
      options?: { onDelta?: (event: { update: FakeDelta }) => void },
    ) => Promise<FakeRun>
  >;
  close: Mock;
  dispose: Mock;
  observed: { mode: number; entries: string[] }[];
  agent: unknown;
  options: (index?: number) => FakeOptions;
}

const sdkMock = vi.hoisted(() => ({
  authStatus: vi.fn(),
  modelsList: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@cursor/sdk", () => ({
  Cursor: {
    auth: { status: sdkMock.authStatus },
    models: { list: sdkMock.modelsList },
  },
  Agent: { create: sdkMock.create },
}));

export function cursorSdkMock(): SdkMockShape {
  return sdkMock;
}

export interface FakeDelta {
  type: string;
  text?: string;
  callId?: string;
  thinkingDurationMs?: number;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens?: number;
  };
}

export interface FakeScenario {
  text?: string;
  thinking?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens?: number;
  };
  error?: string;
  status?: "finished" | "error" | "cancelled";
  waitForCancel?: boolean;
  hang?: boolean;
  nativeTool?: "message" | "delta" | "init";
  resultOnly?: boolean;
  sendError?: string;
  createError?: string;
}

export function installFakeSdk(scenario: FakeScenario = {}): FakeSdk {
  const finished = deferred<void>();
  const run = {
    id: "run-1",
    status: "running" as "running" | "finished" | "error" | "cancelled",
  };
  const send = vi.fn(
    async (_message: string, options?: { onDelta?: (event: { update: FakeDelta }) => void }) => {
      if (scenario.sendError) throw new Error(scenario.sendError);
      const emit = (update: FakeDelta) => options?.onDelta?.({ update });
      return {
        id: "run-1",
        status: "running",
        cancel: vi.fn(async () => {
          run.status = "cancelled";
          finished.resolve();
        }),
        stream: async function* () {
          if (scenario.nativeTool === "init") {
            yield { type: "system", subtype: "init", tools: ["shell"] };
          }
          emit({ type: "thinking-delta", text: scenario.thinking ?? "" });
          if (scenario.thinking) emit({ type: "thinking-completed", thinkingDurationMs: 4 });
          emit({ type: "text-delta", text: scenario.text ?? "Hello" });
          if (scenario.usage) emit({ type: "turn-ended", usage: scenario.usage });
          if (scenario.nativeTool === "delta") {
            emit({ type: "tool-call-started", callId: "call-1" });
          }
          if (scenario.nativeTool === "message") {
            yield {
              type: "assistant",
              message: { content: [{ type: "tool_use", id: "call-1", name: "shell", input: {} }] },
            };
          } else {
            yield {
              type: "assistant",
              message: { content: [{ type: "text", text: scenario.text ?? "Hello" }] },
            };
          }
          if (scenario.hang) await finished.promise;
        },
        wait: vi.fn(async () => {
          if (scenario.waitForCancel) await finished.promise;
          return {
            id: "run-1",
            status: scenario.status ?? (scenario.error ? "error" : "finished"),
            result: scenario.text ?? "Hello",
            error: scenario.error ? { message: scenario.error } : undefined,
            usage: scenario.usage
              ? {
                  ...scenario.usage,
                  totalTokens: scenario.usage.inputTokens + scenario.usage.outputTokens,
                }
              : undefined,
          };
        }),
      };
    },
  );
  const close = vi.fn();
  const dispose = vi.fn(async () => undefined);
  const observed: { mode: number; entries: string[] }[] = [];
  const agent = { agentId: "agent-1", send, close, [Symbol.asyncDispose]: dispose };
  sdkMock.create.mockImplementation(async (options: Record<string, unknown>) => {
    if (scenario.createError) throw new Error(scenario.createError);
    const cwd = (options.local as { cwd: string }).cwd;
    observed.push({ mode: (await stat(cwd)).mode & 0o777, entries: await readdir(cwd) });
    return agent;
  });
  return {
    send,
    close,
    dispose,
    observed,
    agent,
    options: (index = 0) => sdkMock.create.mock.calls[index]?.[0] as FakeOptions,
  };
}
