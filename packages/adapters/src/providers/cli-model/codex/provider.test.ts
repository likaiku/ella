import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  MutableModels,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { withAbort } from "@ella/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_CLI_SHARED_REFUSAL } from "../../../cli-models/personal-access.js";
import {
  CODEX_CLI_NOT_INSTALLED_ERROR,
  CODEX_CLI_SIGNED_OUT_ERROR,
  checkCodexCli,
  openCodex,
} from "./cli.js";
import {
  codexCliModel,
  codexCliProvider,
  registerCodexCliProvider,
  streamCodexCli,
} from "./provider.js";
import { CODEX_CLI_CREDENTIAL_SOURCE, CODEX_CLI_PROVIDER_ID } from "./provider-id.js";

const FAKE_CLI = fileURLToPath(new URL("./fake-cli.test-support.mjs", import.meta.url));
const MODEL_ID = "gpt-5.4";
const SECRETS = {
  OPENAI_API_KEY: "sk-fake-openai-key",
  OPENAI_BASE_URL: "https://relay.example.invalid",
  DATABASE_URL: "postgres://user:fake-password@db.example.invalid/ella",
  ELLA_SERVER_SECRET: "fake-server-secret",
  LC_INTERNAL_TOKEN: "fake-locale-prefixed-secret",
};
const tools = [
  {
    name: "lookup",
    description: "Look up the weather for a city.",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
];
const hello: Context = {
  systemPrompt: "You are a helpful bot.",
  messages: [{ role: "user", content: "Hi", timestamp: 1 }],
  tools,
};

interface Request {
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}
interface Recorded {
  args: string[];
  env: Record<string, string>;
  cwd: string;
  cwdEntries: string[];
  cwdMode: number;
  pid: number;
  requests: Request[];
}
let models: MutableModels;
let model: Model<Api>;

function configure(accessCheck?: () => Promise<string | undefined>) {
  models = registerCodexCliProvider(builtinModels(), { modelId: MODEL_ID, accessCheck });
  model = models.getModel(CODEX_CLI_PROVIDER_ID, MODEL_ID)!;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return state !== "" && !/^[ZX]/.test(state);
  } catch {
    return false;
  }
}

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function fakeCodex(scenario: string) {
  const dir = mkdtempSync(join(tmpdir(), "ella-fake-codex-"));
  const record = join(dir, "record.json");
  writeFileSync(
    join(dir, "codex"),
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" "${scenario}" "${record}" "$@"\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
  return {
    recordPath: record,
    started: () => existsSync(`${record}.spawned`),
    probeStarted: () => existsSync(`${record}.probe`),
    read: () => JSON.parse(readFileSync(record, "utf8")) as Recorded,
    survived: async (timeoutMs = 3_000) => {
      await vi.waitFor(() => expect(existsSync(`${record}.survived`)).toBe(true));
      const pid = Number(readFileSync(`${record}.survived`, "utf8"));
      await vi.waitFor(() => expect(processAlive(pid)).toBe(false), { timeout: timeoutMs });
      return false;
    },
  };
}

async function run(
  context: Context = hello,
  options: { signal?: AbortSignal; onEvent?: (event: AssistantMessageEvent) => void } = {},
) {
  const stream = models.streamSimple(model, context, { signal: options.signal, reasoning: "high" });
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
    options.onEvent?.(event);
  }
  return { events, message: await stream.result() };
}

function previousAssistant(): AssistantMessage {
  return {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Private reasoning is not replayable." },
      { type: "toolCall", id: "call/a", name: "lookup", arguments: { city: "Paris" } },
    ],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 2,
  };
}

describe.skipIf(process.platform === "win32")("Codex CLI provider", () => {
  beforeEach(() => configure(async () => undefined));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("describes a conservative zero-price model and supports direct streaming", async () => {
    expect(model).toMatchObject({
      provider: CODEX_CLI_PROVIDER_ID,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    expect(codexCliModel("unknown-model", builtinModels())).toMatchObject({
      contextWindow: 400_000,
      maxTokens: 32_000,
    });
    expect(codexCliProvider(builtinModels(), { modelId: MODEL_ID }).getModels()).toHaveLength(1);
    expect(CODEX_CLI_CREDENTIAL_SOURCE).toBe("CLI");
    fakeCodex("reply");
    const stream = streamCodexCli(model, normalizeContext(hello), {
      assertAllowed: async () => undefined,
    });
    const message = await stream.result();
    expect(message.stopReason, message.errorMessage).toBe("stop");
  });

  it("initializes, reads account/config, hardens the thread, and streams text/reasoning/last usage", async () => {
    const cli = fakeCodex("reply");
    const { events, message } = await run();
    expect(message.stopReason, message.errorMessage).toBe("stop");
    expect(message.content).toEqual([
      { type: "thinking", thinking: "Let me think.", thinkingSignature: "" },
      { type: "text", text: "Hello there" },
    ]);
    expect(message.responseId).toBe("turn_1");
    expect(message.usage).toMatchObject({
      input: 9,
      cacheRead: 3,
      cacheWrite: 0,
      output: 7,
      reasoning: 2,
      totalTokens: 19,
      cost: { total: 0 },
    });
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_delta",
      "thinking_end",
      "text_start",
      "text_delta",
      "text_delta",
      "text_end",
      "done",
    ]);
    const record = cli.read();
    expect(record.args).toEqual(["app-server"]);
    const request = (method: string) => record.requests.find((entry) => entry.method === method)!;
    expect(request("initialize").params).toEqual({
      clientInfo: { name: "ella", title: "Ella", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    expect(request("account/read").params).toEqual({ refreshToken: false });
    expect(record.requests.filter((entry) => entry.method === "account/read")).toHaveLength(1);
    expect(record.requests.filter((entry) => entry.method === "initialize")).toHaveLength(1);
    expect(request("config/read").params).toMatchObject({
      cwd: realpathSync(record.cwd),
      includeLayers: false,
    });
    expect(request("thread/start").params).toMatchObject({
      model: MODEL_ID,
      modelProvider: "openai",
      cwd: record.cwd,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      baseInstructions: "You are a helpful bot.",
      developerInstructions: "You are a helpful bot.",
      dynamicTools: [
        {
          name: "lookup",
          description: tools[0]!.description,
          inputSchema: tools[0]!.parameters,
        },
      ],
      config: {
        features: {
          shell_tool: false,
          apply_patch_freeform: false,
          web_search_request: false,
          view_image: false,
          multi_agent: false,
        },
        mcp_servers: {},
        web_search: "disabled",
        sandbox_mode: "read-only",
      },
    });
    expect(request("turn/start").params).toMatchObject({
      threadId: "thread_1",
      input: [{ type: "text", text: "Hi", textElements: [] }],
      approvalPolicy: "never",
      cwd: record.cwd,
      effort: "high",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      summary: "auto",
    });
    expect(request("thread/inject_items")).toBeUndefined();
  });

  it("replays prior Responses history and sends only the current images to turn/start", async () => {
    const cli = fakeCodex("reply");
    const image = { type: "image" as const, mimeType: "image/png", data: "aW1hZ2U=" };
    const { message } = await run({
      ...hello,
      messages: [
        { role: "user", content: "Earlier", timestamp: 1 },
        previousAssistant(),
        {
          role: "toolResult",
          toolCallId: "call/a",
          toolName: "lookup",
          content: [{ type: "text", text: "Sunny" }, image],
          isError: false,
          timestamp: 3,
        },
        { role: "user", content: [image, { type: "text", text: "Current" }], timestamp: 4 },
      ],
    });
    expect(message.stopReason, message.errorMessage).toBe("stop");
    const requests = cli.read().requests;
    expect(requests.find((entry) => entry.method === "thread/inject_items")?.params).toEqual({
      threadId: "thread_1",
      items: [
        { role: "user", content: [{ type: "input_text", text: "Earlier" }] },
        {
          role: "assistant",
          content: [
            {
              type: "function_call",
              call_id: expect.any(String),
              name: "lookup",
              arguments: '{"city":"Paris"}',
            },
          ],
        },
        {
          type: "function_call_output",
          call_id: expect.any(String),
          output: [
            { type: "input_text", text: "Sunny" },
            { type: "input_image", image_url: "data:image/png;base64,aW1hZ2U=" },
          ],
        },
      ],
    });
    expect(requests.find((entry) => entry.method === "turn/start")?.params?.input).toEqual([
      { type: "image", url: "data:image/png;base64,aW1hZ2U=" },
      { type: "text", text: "Current", textElements: [] },
    ]);
  });

  it("hands a dynamic tool call to Pi, interrupts, and never answers or executes it", async () => {
    const cli = fakeCodex("tool");
    const { events, message } = await run();
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toEqual([
      { type: "toolCall", id: "call_1", name: "lookup", arguments: { city: "Taipei" } },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "toolcall_start",
      "toolcall_end",
      "done",
    ]);
    await vi.waitFor(() => {
      const interrupt = cli.read().requests.find((entry) => entry.method === "turn/interrupt");
      expect(interrupt?.params).toEqual({ threadId: "thread_1", turnId: "turn_1" });
    });
    expect(cli.read().requests.some((entry) => entry.method === "item/tool/call")).toBe(false);
    expect(await cli.survived()).toBe(false);
  });

  it.each([
    ["commandExecution", "native command"],
    ["fileChange", "native patch"],
    ["mcpToolCall", "native MCP"],
    ["webSearch", "native web search"],
    ["imageView", "native image view"],
    ["collabAgentToolCall", "native subagent"],
    ["unknownItem", "unknown native item"],
  ])("fails closed on a %s item", async (type, label) => {
    fakeCodex(`native-${type}`);
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain(label);
  });

  it("kills lingering descendants when the CLI leader has already crashed", async () => {
    const cli = fakeCodex("crash-turn");
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toMatch(/exit code 3/);
    expect(await cli.survived()).toBe(false);
  });

  it("enforces the startup deadline after initialization", async () => {
    const cli = fakeCodex("hang-startup");
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let startup: AbortController | undefined;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms !== 30_000) return timeout(ms);
      startup = new AbortController();
      return startup.signal;
    });
    try {
      const running = run(hello, { signal: timeout(5_000) });
      await vi.waitFor(
        () => {
          expect(existsSync(cli.recordPath)).toBe(true);
          expect(cli.read().requests.some((entry) => entry.method === "account/read")).toBe(true);
        },
        { timeout: 5_000 },
      );
      expect(startup).toBeDefined();
      startup!.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      const { events, message } = await running;
      expect(message.stopReason).toBe("error");
      expect(message.errorMessage).toMatch(/timeout/i);
      const terminal = events.find((event) => event.type === "error");
      expect(terminal).toBeDefined();
      expect(await cli.survived()).toBe(false);
      await vi.waitFor(() => expect(existsSync(cli.read().cwd)).toBe(false));
      expect(terminal?.error.stopReason).toBe("error");
      expect(terminal?.error.errorMessage).toMatch(/timeout/i);
      expect(message.stopReason).toBe("error");
      expect(message.errorMessage).toMatch(/timeout/i);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("bounds interrupt acknowledgement before cleaning up the process group", async () => {
    const cli = fakeCodex("tool-no-interrupt-reply");
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let interrupt: AbortController | undefined;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms !== 2_000) return timeout(ms);
      interrupt = new AbortController();
      return interrupt.signal;
    });
    const safety = new AbortController();
    try {
      const running = run(hello, { signal: safety.signal });
      await vi.waitFor(
        () => {
          expect(existsSync(cli.recordPath)).toBe(true);
          expect(cli.read().requests.some((entry) => entry.method === "turn/interrupt")).toBe(true);
        },
        { timeout: 5_000 },
      );
      expect(interrupt).toBeDefined();
      interrupt!.abort(
        new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      );
      const { message } = await running;
      expect(message.stopReason).toBe("toolUse");
      expect(await cli.survived()).toBe(false);
      await vi.waitFor(() => expect(existsSync(cli.read().cwd)).toBe(false));
    } finally {
      safety.abort();
      timeoutSpy.mockRestore();
    }
  });

  it("fails closed on an unknown server request", async () => {
    fakeCodex("unknown-request");
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("unknown server request");
  });

  it("cleans up a fatal startup notification without waiting for the deadline", async () => {
    const cli = fakeCodex("fatal-startup-notification");
    const { message } = await run(hello, { signal: AbortSignal.timeout(5_000) });
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("startup failed");
    expect(await cli.survived()).toBe(false);
    await vi.waitFor(() => expect(existsSync(cli.read().cwd)).toBe(false));
  });

  it("uses a fresh private empty cwd and removes it and the process group", async () => {
    const cli = fakeCodex("linger-reply");
    await run();
    const first = cli.read();
    expect(first.cwdEntries).toEqual([]);
    expect(first.cwdMode).toBe(0o700);
    expect(await cli.survived()).toBe(false);
    await vi.waitFor(() => expect(existsSync(first.cwd)).toBe(false));
    await run();
    expect(cli.read().cwd).not.toBe(first.cwd);
  });

  it("detects a live lingering child instead of accepting a missing process group", async () => {
    const cli = fakeCodex("reply");
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    const exited = once(child, "exit");
    try {
      writeFileSync(`${cli.recordPath}.survived`, String(child.pid));
      await expect(cli.survived(50)).rejects.toThrow();
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  });

  it("filters all server secrets from the child environment", async () => {
    for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
    const cli = fakeCodex("reply");
    await run();
    const { env } = cli.read();
    for (const name of Object.keys(SECRETS)) expect(env).not.toHaveProperty(name);
    for (const secret of Object.values(SECRETS))
      expect(Object.values(env).join("\n")).not.toContain(secret);
    expect(env.HOME).toBe(process.env.HOME);
  });

  it.each([
    ["old-version", /older than 0\.156\.0/],
    ["signed-out", CODEX_CLI_SIGNED_OUT_ERROR],
    ["crash", /exit code 3/],
    ["bad-json", /not JSON-RPC/],
    ["auth-error", CODEX_CLI_SIGNED_OUT_ERROR],
    ["late-error", /upstream failed/],
    ["unsafe-config", /native tools or MCP servers are enabled/],
    ["unsafe-sandbox", /read-only sandbox/],
    ["idle", /stopped responding/],
  ])("reports %s clearly", async (scenario, error) => {
    fakeCodex(scenario);
    if (scenario === "idle") vi.stubEnv("MODEL_STREAM_IDLE_TIMEOUT_MS", "500");
    const { message } = await run();
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toMatch(error);
  });

  it("reports a missing executable", async () => {
    vi.stubEnv("PATH", mkdtempSync(join(tmpdir(), "ella-no-codex-")));
    const { message } = await run();
    expect(message.errorMessage).toBe(CODEX_CLI_NOT_INSTALLED_ERROR);
  });

  it("preserves a Windows spawn failure while cleaning up initialization", async () => {
    vi.stubEnv("PATH", mkdtempSync(join(tmpdir(), "ella-no-codex-")));
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    await expect(
      openCodex(mkdtempSync(join(tmpdir(), "ella-spawn-error-")), AbortSignal.timeout(1_000)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not spawn after pre-cancellation or cancellation during startup", async () => {
    const cli = fakeCodex("hang-version");
    const before = new AbortController();
    before.abort();
    expect((await run(hello, { signal: before.signal })).message.stopReason).toBe("aborted");
    const during = new AbortController();
    const running = run(hello, { signal: during.signal });
    await vi.waitFor(() => expect(cli.probeStarted()).toBe(true));
    during.abort();
    expect((await running).message.stopReason).toBe("aborted");
  });

  it("reports cancellation while app-server initialization is pending as aborted", async () => {
    const cli = fakeCodex("hang-initialize");
    const controller = new AbortController();
    const running = run(hello, { signal: controller.signal });
    await vi.waitFor(() =>
      expect(cli.read().requests.some((entry) => entry.method === "initialize")).toBe(true),
    );
    controller.abort();
    const { message } = await running;
    expect(message.stopReason).toBe("aborted");
    expect(message.errorMessage).toBe("Request was aborted");
    expect(await cli.survived()).toBe(false);
  });

  it("cancels an active turn and kills its process group", async () => {
    const cli = fakeCodex("hang");
    const controller = new AbortController();
    const { message } = await run(hello, {
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === "text_delta") controller.abort();
      },
    });
    expect(message.stopReason).toBe("aborted");
    expect(await cli.survived()).toBe(false);
  });

  it("enforces personal CLI access before starting Codex", async () => {
    const cli = fakeCodex("reply");
    configure(async () => PERSONAL_CLI_SHARED_REFUSAL);
    expect((await run()).message.errorMessage).toBe(PERSONAL_CLI_SHARED_REFUSAL);
    expect(cli.started()).toBe(false);
  });

  it("exposes a readiness probe using the same version and authentication checks", async () => {
    fakeCodex("signed-out");
    await expect(checkCodexCli(mkdtempSync(join(tmpdir(), "ella-probe-")))).rejects.toThrow(
      CODEX_CLI_SIGNED_OUT_ERROR,
    );
  });

  it("cancels a readiness probe while the account request is pending", async () => {
    const cli = fakeCodex("hang-startup");
    const controller = new AbortController();
    try {
      const checking = checkCodexCli(mkdtempSync(join(tmpdir(), "ella-probe-")), controller.signal);
      await vi.waitFor(
        () => {
          expect(existsSync(cli.recordPath)).toBe(true);
          expect(cli.read().requests.some((entry) => entry.method === "account/read")).toBe(true);
          expect(existsSync(`${cli.recordPath}.survived`)).toBe(true);
        },
        { timeout: 5_000 },
      );
      controller.abort();
      await expect(withAbort(checking, AbortSignal.timeout(1_000))).rejects.toBe(
        controller.signal.reason,
      );
      expect(await cli.survived()).toBe(false);
    } finally {
      if (existsSync(cli.recordPath) && processAlive(cli.read().pid)) {
        killProcessGroup(cli.read().pid);
      }
    }
  });
});
