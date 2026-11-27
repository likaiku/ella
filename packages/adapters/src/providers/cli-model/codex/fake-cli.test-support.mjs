// Offline stand-in for `codex app-server`. Usage: node fake-cli.mjs <scenario> <record> <args>
import { spawn } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [scenario, recordPath, ...args] = process.argv.slice(2);
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const note = (method, params) => send({ method, params });
const record = { args, env: process.env, cwd: process.cwd(), requests: [] };
const save = () =>
  writeFileSync(
    recordPath,
    JSON.stringify({
      ...record,
      cwdEntries: readdirSync(record.cwd),
      cwdMode: statSync(record.cwd).mode & 0o777,
    }),
  );
const exit = (code = 0) => process.stdout.write("", () => process.exit(code));

if (args[0] === "--version") {
  writeFileSync(`${recordPath}.probe`, "");
  if (scenario === "hang-version") setInterval(() => {}, 60_000);
  else process.stdout.write(scenario === "old-version" ? "codex-cli 0.121.0\n" : "codex-cli 0.156.0\n", () => process.exit(0));
} else {
  await chat();
}

async function chat() {
  writeFileSync(`${recordPath}.spawned`, "");
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let threadId;
  let turnId;
  const reply = (id, result) => send({ id, result });
  const error = (id, message, code = -32000) =>
    send({ id, error: { code, message } });

  // A separate process makes process-group cleanup observable after the CLI is killed.
  const linger = () => {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeFileSync(`${recordPath}.survived`, String(child.pid));
  };

  for await (const line of lines) {
    if (scenario === "bad-json") {
      process.stdout.write("Welcome to Codex!\n");
      break;
    }
    if (scenario === "crash") {
      process.stderr.write("fatal: token sk-fake-123 was rejected\n");
      process.exit(3);
    }
    const request = JSON.parse(line);
    record.requests.push(request);
    save();
    const { id, method, params = {} } = request;
    if (method === "initialize") {
      reply(id, { codexHome: "/unused", platformFamily: "unix", platformOs: "macos", userAgent: "codex-cli/0.156.0" });
    } else if (method === "account/read") {
      if (scenario === "signed-out") error(id, "Not signed in", 401);
      else reply(id, { account: scenario === "signed-out" ? null : { type: "chatgpt", planType: "plus", email: "fake@example.invalid" }, requiresOpenaiAuth: false });
    } else if (method === "config/read") {
      reply(id, {
        config: scenario === "unsafe-config"
          ? { features: { shell_tool: true }, mcp_servers: { native: {} } }
          : { features: { shell_tool: false }, mcp_servers: {} },
        origins: {},
      });
    } else if (method === "thread/start") {
      threadId = "thread_1";
      reply(id, {
        thread: { id: threadId },
        model: params.model,
        modelProvider: "openai",
        sandbox: scenario === "unsafe-sandbox" ? { type: "dangerFullAccess" } : { type: "readOnly", networkAccess: false },
      });
      note("thread/started", { thread: { id: threadId } });
    } else if (method === "thread/inject_items") {
      reply(id, {});
    } else if (method === "turn/start") {
      turnId = "turn_1";
      reply(id, { turn: { id: turnId, items: [], status: "inProgress" } });
      note("turn/started", { threadId, turn: { id: turnId, items: [], status: "inProgress" } });
      await respond(id);
    } else if (method === "turn/interrupt") {
      reply(id, {});
    } else if (id !== undefined) {
      error(id, `Unexpected client request ${method}`);
    }
  }
}

async function respond(toolRequestId) {
  if (scenario === "hang" || scenario === "idle") {
    note("item/agentMessage/delta", { threadId: "thread_1", turnId: "turn_1", itemId: "msg_1", delta: "Partial" });
    linger();
    return;
  }
  if (scenario === "crash-turn") process.exit(3);
  if (scenario === "tool") {
    send({
      id: 900,
      method: "item/tool/call",
      params: {
        threadId: "thread_1",
        turnId: "turn_1",
        callId: "call_1",
        tool: "lookup",
        arguments: { city: "Taipei" },
      },
    });
    linger();
    return;
  }
  if (scenario === "unknown-request") {
    send({ id: 901, method: "item/unknown/request", params: {} });
    linger();
    return;
  }
  if (scenario.startsWith("native-")) {
    const type = scenario.slice("native-".length);
    writeFileSync(`${recordPath}.native-executed`, "");
    note("item/completed", {
      threadId: "thread_1",
      turnId: "turn_1",
      completedAtMs: 1,
      item: { id: "native_1", type, command: "echo forbidden" },
    });
    linger();
    return;
  }
  if (scenario === "auth-error") {
    note("error", {
      threadId: "thread_1",
      turnId: "turn_1",
      willRetry: false,
      error: { message: "Unauthorized: please sign in", codexErrorInfo: "unauthorized" },
    });
    return;
  }
  note("item/reasoning/summaryTextPart/delta", {
    threadId: "thread_1", turnId: "turn_1", itemId: "reasoning_1", summaryIndex: 0, delta: "Let me ",
  });
  note("item/reasoning/summaryText/delta", {
    threadId: "thread_1", turnId: "turn_1", itemId: "reasoning_1", summaryIndex: 0, delta: "think.",
  });
  note("item/completed", {
    threadId: "thread_1", turnId: "turn_1", completedAtMs: 1,
    item: { id: "reasoning_1", type: "reasoning", summary: ["Let me think."], content: [] },
  });
  note("item/agentMessage/delta", {
    threadId: "thread_1", turnId: "turn_1", itemId: "msg_1", delta: "Hello",
  });
  note("item/agentMessage/delta", {
    threadId: "thread_1", turnId: "turn_1", itemId: "msg_1", delta: " there",
  });
  note("item/completed", {
    threadId: "thread_1", turnId: "turn_1", completedAtMs: 2,
    item: { id: "msg_1", type: "agentMessage", text: "Hello there" },
  });
  note("thread/tokenUsage/updated", {
    threadId: "thread_1", turnId: "turn_1",
    tokenUsage: {
      last: { inputTokens: 12, cachedInputTokens: 3, cacheWriteInputTokens: 0, outputTokens: 7, reasoningOutputTokens: 2, totalTokens: 19 },
      total: { inputTokens: 120, cachedInputTokens: 30, cacheWriteInputTokens: 0, outputTokens: 70, reasoningOutputTokens: 20, totalTokens: 190 },
      modelContextWindow: 400000,
    },
  });
  note("turn/completed", {
    threadId: "thread_1",
    turn: scenario === "late-error"
      ? { id: "turn_1", status: "failed", items: [], error: { message: "upstream failed" } }
      : { id: "turn_1", status: "completed", items: [] },
  });
  if (scenario === "linger-reply") linger();
}
