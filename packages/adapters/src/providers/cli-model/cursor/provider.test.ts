import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Api,
  AssistantMessageEvent,
  Context,
  Model,
  MutableModels,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeScenario } from "./fake-sdk.test-support.js";
import { cursorSdkMock, installFakeSdk } from "./fake-sdk.test-support.js";
import {
  CURSOR_AGENT_PROVIDER_ID,
  cursorAgentModel,
  cursorAgentProvider,
  registerCursorAgentProvider,
} from "./provider.js";
import {
  assertCursorAgentReady,
  CURSOR_AGENT_ENV_KEY_ERROR,
  CURSOR_AGENT_SIGNED_OUT_ERROR,
  cursorAgentAuthStatus,
  listCursorAgentModels,
} from "./sdk.js";
import { serializeCursorAgentTranscript } from "./stream.js";

const sdkMock = cursorSdkMock();

const MODEL_ID = "cursor-test-model";
const SERVER_SECRETS = {
  DATABASE_URL: "postgres://user:fake-password@db.example.invalid/ella",
  OPENAI_API_KEY: "sk-fake-server-key",
  CURSOR_API_KEY: "cursor-fake-server-key",
  GROK_BUILD_API_KEY: "grok-fake-server-key",
};
const hello: Context = {
  systemPrompt: "You are a helpful bot.",
  messages: [{ role: "user", content: "Hi", timestamp: 1 }],
};

let models: MutableModels;
let model: Model<Api>;

function configure(accessCheck?: () => Promise<string | undefined>) {
  models = registerCursorAgentProvider(builtinModels(), { modelId: MODEL_ID, accessCheck });
  model = models.getModel(CURSOR_AGENT_PROVIDER_ID, MODEL_ID)!;
}

async function run(
  context: Context = hello,
  options: { signal?: AbortSignal; onEvent?: (event: AssistantMessageEvent) => void } = {},
) {
  const stream = models.streamSimple(model, context, { signal: options.signal });
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
    options.onEvent?.(event);
  }
  return { events, message: await stream.result() };
}

function signedIn() {
  sdkMock.authStatus.mockResolvedValue({
    status: "logged-in",
    backendUrl: "https://api.cursor.com",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  signedIn();
  vi.stubEnv("DATABASE_URL", SERVER_SECRETS.DATABASE_URL);
  vi.stubEnv("OPENAI_API_KEY", SERVER_SECRETS.OPENAI_API_KEY);
  configure(async () => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Cursor Agent provider", () => {
  it("registers a conservative text-only, zero-cost model card", () => {
    expect(model).toMatchObject({
      id: MODEL_ID,
      provider: CURSOR_AGENT_PROVIDER_ID,
      api: "cursor-agent-sdk",
      input: ["text"],
      reasoning: true,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    expect(cursorAgentModel(MODEL_ID, models)).toEqual(model);
    expect(cursorAgentProvider(models, { modelId: MODEL_ID }).id).toBe(CURSOR_AGENT_PROVIDER_ID);
  });

  it("requires the personal access hook", async () => {
    configure(undefined);
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("inside the Ella API and worker");
    expect(sdkMock.create).not.toHaveBeenCalled();
  });

  it("checks personal access on every turn", async () => {
    const accessCheck = vi.fn(async () => undefined);
    configure(accessCheck);
    await run();
    await run();
    expect(accessCheck).toHaveBeenCalledTimes(2);
  });

  it("refuses a rejected personal access check", async () => {
    configure(async () => "Personal access is off.");
    const { message } = await run();
    expect(message.errorMessage).toContain("Personal access is off.");
    expect(sdkMock.create).not.toHaveBeenCalled();
  });

  it("uses an isolated text-only SDK agent and cleans it up", async () => {
    const fake = installFakeSdk({
      thinking: "Think",
      text: "Hello",
      usage: {
        inputTokens: 12,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 4,
        reasoningTokens: 2,
      },
    });
    const { events, message } = await run();
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_end",
      "text_start",
      "text_delta",
      "text_end",
      "done",
    ]);
    expect(message.content).toEqual([
      { type: "thinking", thinking: "Think" },
      { type: "text", text: "Hello" },
    ]);
    expect(message.responseId).toBe("run-1");
    expect(message.usage).toMatchObject({
      input: 5,
      output: 7,
      cacheRead: 3,
      cacheWrite: 4,
      reasoning: 2,
      totalTokens: 19,
      cost: { total: 0 },
    });
    const options = fake.options();
    expect(options.tools).toEqual([]);
    expect(options.local).toEqual({ cwd: expect.any(String), settingSources: [] });
    expect(options.systemPrompt).toContain("You are a helpful bot.");
    expect(options.systemPrompt).toContain("no tools");
    for (const key of ["apiKey", "mcpServers", "agents", "cloud", "env", "envVars"]) {
      expect(options).not.toHaveProperty(key);
    }
    expect(options.local).not.toHaveProperty("customTools");
    const cwd = options.local.cwd as string;
    expect(cwd.startsWith(join(tmpdir(), "ella-cursor-agent-"))).toBe(true);
    expect(fake.observed).toEqual([{ mode: 0o700, entries: [] }]);
    expect(existsSync(cwd)).toBe(false);
    expect(fake.close).toHaveBeenCalledOnce();
    expect(fake.dispose).toHaveBeenCalledOnce();
    expect(JSON.stringify(fake.send.mock.calls)).not.toContain(SERVER_SECRETS.DATABASE_URL);
    expect(JSON.stringify(fake.send.mock.calls)).not.toContain(SERVER_SECRETS.OPENAI_API_KEY);
  });

  it("serializes history as labeled text rather than native tool calls", async () => {
    const fake = installFakeSdk();
    const context: Context = {
      systemPrompt: "System",
      messages: [
        { role: "user", content: "Earlier", timestamp: 1 },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Reason" },
            { type: "text", text: "Answer" },
            { type: "toolCall", id: "call-1", name: "lookup", arguments: { city: "Paris" } },
          ],
          api: "test",
          provider: "test",
          model: "test",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "toolUse",
          timestamp: 2,
        },
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "lookup",
          content: [{ type: "text", text: "Sunny" }],
          details: { temperature: 20 },
          isError: false,
          timestamp: 3,
        },
        { role: "user", content: "Continue", timestamp: 4 },
      ],
    };
    await run(context);
    const prompt = fake.send.mock.calls[0]![0] as string;
    expect(prompt).toContain("USER:\nEarlier");
    expect(prompt).toContain("ASSISTANT:\nTHINKING: Reason\nAnswer");
    expect(prompt).toContain("TOOL_CALL: lookup (call-1)");
    expect(prompt).toContain('{"city":"Paris"}');
    expect(prompt).toContain("TOOL_RESULT: lookup (call-1)");
    expect(prompt).toContain("Sunny");
    expect(prompt).toContain('"temperature":20');
    expect(prompt).toContain("USER:\nContinue");
    expect(fake.send.mock.calls[0]![1]).toEqual({ onDelta: expect.any(Function) });
    expect(serializeCursorAgentTranscript(context)).toBe(prompt);
  });

  it("rejects image input clearly instead of silently dropping it", async () => {
    const fake = installFakeSdk();
    const { message } = await run({
      ...hello,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
          ],
          timestamp: 1,
        },
      ],
    });
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("text-only");
    expect(sdkMock.create).not.toHaveBeenCalled();
    expect(fake.send).not.toHaveBeenCalled();
  });

  it.each<FakeScenario>([
    { nativeTool: "init" },
    { nativeTool: "delta" },
    { nativeTool: "message" },
  ])("fails closed if the SDK enables or invokes a native tool: %j", async (scenario) => {
    installFakeSdk(scenario);
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("native tools");
  });

  it("cancels the SDK run on abort and still closes the runtime", async () => {
    const fake = installFakeSdk({ waitForCancel: true });
    const controller = new AbortController();
    const pending = run(hello, { signal: controller.signal });
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledOnce());
    const sdkRun = await fake.send.mock.results[0]!.value;
    controller.abort();
    const { message } = await pending;
    expect(message.stopReason).toBe("aborted");
    expect(sdkRun.cancel).toHaveBeenCalledOnce();
    expect(fake.close).toHaveBeenCalledOnce();
    expect(fake.dispose).toHaveBeenCalledOnce();
    expect(fake.options().local.cwd && existsSync(fake.options().local.cwd as string)).toBe(false);
  });

  it("cancels a hung SDK event stream without waiting for iterator cleanup", async () => {
    const fake = installFakeSdk({ hang: true });
    const controller = new AbortController();
    const pending = run(hello, { signal: controller.signal });
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledOnce());
    const sdkRun = await fake.send.mock.results[0]!.value;
    controller.abort();
    const { message } = await pending;
    expect(message.stopReason).toBe("aborted");
    expect(sdkRun.cancel).toHaveBeenCalledOnce();
    expect(fake.dispose).toHaveBeenCalledOnce();
    expect(existsSync(fake.options().local.cwd as string)).toBe(false);
  });

  it("cleans up when sending fails", async () => {
    const fake = installFakeSdk({ sendError: "send failed" });
    const { message } = await run();
    expect(message.errorMessage).toContain("send failed");
    expect(fake.close).toHaveBeenCalledOnce();
    expect(fake.dispose).toHaveBeenCalledOnce();
    expect(existsSync(fake.options().local.cwd as string)).toBe(false);
  });

  it("cleans up when agent creation fails", async () => {
    const fake = installFakeSdk({ createError: "create failed" });
    const { message } = await run();
    expect(message.errorMessage).toContain("create failed");
    expect(fake.close).not.toHaveBeenCalled();
    const cwd = fake.options().local.cwd as string;
    expect(existsSync(cwd)).toBe(false);
    expect(await readdir(tmpdir())).not.toContain(cwd.split("/").at(-1));
  });

  it("bounds and redacts provider errors", async () => {
    installFakeSdk({ error: `Authorization: Bearer fake-secret ${"x".repeat(2_000)}` });
    const { message } = await run();
    expect(message.errorMessage).not.toContain("fake-secret");
    expect(message.errorMessage).toContain("[redacted]");
    expect(message.errorMessage!.length).toBeLessThan(700);
  });

  it("explains the account-gated custom system prompt", async () => {
    installFakeSdk({
      sendError:
        "Custom system prompt is not enabled for this account. Contact Cursor support to request access.",
    });
    const { message } = await run();
    expect(message.errorMessage).toContain("Custom system prompts are not enabled");
    expect(message.errorMessage).toContain("Cursor support");
  });
});

describe("Cursor SDK readiness", () => {
  it("reports SDK sign-in without exposing credentials", async () => {
    sdkMock.authStatus.mockResolvedValue({
      status: "logged-in",
      email: "person@example.invalid",
      apiKeyExpiresAtMs: 123,
    });
    await expect(cursorAgentAuthStatus()).resolves.toEqual({
      signedIn: true,
      email: "person@example.invalid",
      expiresAt: 123,
    });
    await expect(assertCursorAgentReady()).resolves.toBeUndefined();
  });

  it("returns a clear SDK-sign-in-required error and never creates an agent", async () => {
    sdkMock.authStatus.mockResolvedValue({ status: "logged-out" });
    await expect(assertCursorAgentReady()).rejects.toThrow(CURSOR_AGENT_SIGNED_OUT_ERROR);
    const { message } = await run();
    expect(message.errorMessage).toBe(CURSOR_AGENT_SIGNED_OUT_ERROR);
    expect(sdkMock.create).not.toHaveBeenCalled();
  });

  it.each(["CURSOR_API_KEY", "GROK_BUILD_API_KEY", "cursor_api_key"])(
    "refuses ambient SDK API keys from %s",
    async (name) => {
      vi.stubEnv(name, "fake-ambient-key");
      await expect(assertCursorAgentReady()).rejects.toThrow(CURSOR_AGENT_ENV_KEY_ERROR);
      const { message } = await run();
      expect(message.errorMessage).toBe(CURSOR_AGENT_ENV_KEY_ERROR);
      expect(sdkMock.create).not.toHaveBeenCalled();
    },
  );

  it("lists SDK models only after stored sign-in and without an environment key", async () => {
    sdkMock.modelsList.mockResolvedValue([{ id: "model-a", displayName: "Model A" }]);
    await expect(listCursorAgentModels()).resolves.toEqual([
      { id: "model-a", displayName: "Model A" },
    ]);
    expect(sdkMock.modelsList).toHaveBeenCalledWith();
    vi.stubEnv("CURSOR_API_KEY", "fake-ambient-key");
    await expect(listCursorAgentModels()).rejects.toThrow(CURSOR_AGENT_ENV_KEY_ERROR);
  });
});
