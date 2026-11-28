// Offline stand-in for `codex app-server`. Usage: node fake-cli.mjs <scenario> <record> <args>
import { spawn } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [scenario, recordPath, ...args] = process.argv.slice(2);
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const note = (method, params) => send({ method, params });
const record = { args, env: process.env, cwd: process.cwd(), requests: [], pid: process.pid };
const save = () =>
  writeFileSync(
    recordPath,
    JSON.stringify({
      ...record,
      cwdEntries: readdirSync(record.cwd),
      cwdMode: statSync(record.cwd).mode & 0o777,
    }),
  );

// A separate process makes process-group cleanup observable after the CLI is killed.
const linger = () => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    stdio: "ignore",
  });
  writeFileSync(`${recordPath}.survived`, String(child.pid));
};

if (args[0] === "--version") {
  writeFileSync(`${recordPath}.probe`, "");
  if (scenario === "hang-version") setInterval(() => {}, 60_000);
  else
    process.stdout.write(
      scenario === "old-version" ? "codex-cli 0.121.0\n" : "codex-cli 0.156.0\n",
      () => process.exit(0),
    );
} else {
  await chat();
}

async function chat() {
  writeFileSync(`${recordPath}.spawned`, "");
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let threadId;
  let turnId;
  const reply = (id, result) => send({ id, result });
  const error = (id, message, code = -32000) => send({ id, error: { code, message } });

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
      if (scenario === "hang-initialize") {
        linger();
        return;
      }
      reply(id, {
        codexHome: "/unused",
        platformFamily: "unix",
        platformOs: "macos",
        userAgent: "codex-cli/0.156.0",
      });
      if (scenario === "fatal-startup-notification") {
        linger();
        note("error", { error: { message: "startup failed" } });
        return;
      }
    } else if (method === "account/read") {
      if (scenario === "hang-startup") {
        linger();
        return;
      }
      if (scenario === "signed-out") error(id, "Not signed in", 401);
      else
        reply(id, {
          account:
            scenario === "signed-out"
              ? null
              : { type: "chatgpt", planType: "plus", email: "fake@example.invalid" },
          requiresOpenaiAuth: false,
        });
    } else if (method === "config/read") {
      reply(id, {
        config:
          scenario === "unsafe-config"
            ? { features: { shell_tool: true }, mcp_servers: { native: {} } }
            : {
                features: {
                  shell_tool: false,
                  view_image: false,
                  web_search_request: false,
                  multi_agent: false,
                },
                mcp_servers: {},
                tools: { web_search: null },
                web_search: "disabled",
                sandbox_mode: "read-only",
              },
        origins: {},
      });
    } else if (method === "thread/start") {
      threadId = "thread_1";
      reply(id, {
        thread: { id: threadId },
        model: params.model,
        modelProvider: "openai",
        sandbox:
          scenario === "unsafe-sandbox"
            ? { type: "dangerFullAccess" }
            : { type: "readOnly", networkAccess: false },
      });
      note("thread/started", { thread: { id: threadId } });
    } else if (method === "thread/inject_items") {
      reply(id, {});
    } else if (method === "turn/start") {
      turnId = "turn_1";
      reply(id, { turn: { id: turnId, items: [], status: "inProgress" } });
      note("turn/started", { threadId, turn: { id: turnId, items: [], status: "inProgress" } });
      await respond();
    } else if (method === "turn/interrupt") {
      if (scenario !== "tool-no-interrupt-reply") reply(id, {});
    } else if (id !== undefined) {
      error(id, `Unexpected client request ${method}`);
    }
  }
}

async function respond() {
  if (scenario === "hang" || scenario === "idle") {
    linger();
    note("item/agentMessage/delta", {
      threadId: "thread_1",
      turnId: "turn_1",
      itemId: "msg_1",
      delta: "Partial",
    });
    return;
  }
  if (scenario === "crash-turn") {
    linger();
    process.exit(3);
  }
  if (scenario === "tool" || scenario === "tool-no-interrupt-reply") {
    linger();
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
    return;
  }
  if (scenario === "unknown-request") {
    linger();
    send({ id: 901, method: "item/unknown/request", params: {} });
    return;
  }
  if (scenario.startsWith("native-")) {
    const type = scenario.slice("native-".length);
    linger();
    note("item/completed", {
      threadId: "thread_1",
      turnId: "turn_1",
      completedAtMs: 1,
      item: { id: "native_1", type, command: "echo forbidden" },
    });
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
    threadId: "thread_1",
    turnId: "turn_1",
    itemId: "reasoning_1",
    summaryIndex: 0,
    delta: "Let me ",
  });
  note("item/reasoning/summaryText/delta", {
    threadId: "thread_1",
    turnId: "turn_1",
    itemId: "reasoning_1",
    summaryIndex: 0,
    delta: "think.",
  });
  note("item/completed", {
    threadId: "thread_1",
    turnId: "turn_1",
    completedAtMs: 1,
    item: { id: "reasoning_1", type: "reasoning", summary: ["Let me think."], content: [] },
  });
  note("item/agentMessage/delta", {
    threadId: "thread_1",
    turnId: "turn_1",
    itemId: "msg_1",
    delta: "Hello",
  });
  note("item/agentMessage/delta", {
    threadId: "thread_1",
    turnId: "turn_1",
    itemId: "msg_1",
    delta: " there",
  });
  note("item/completed", {
    threadId: "thread_1",
    turnId: "turn_1",
    completedAtMs: 2,
    item: { id: "msg_1", type: "agentMessage", text: "Hello there" },
  });
  note("thread/tokenUsage/updated", {
    threadId: "thread_1",
    turnId: "turn_1",
    tokenUsage: {
      last: {
        inputTokens: 12,
        cachedInputTokens: 3,
        cacheWriteInputTokens: 0,
        outputTokens: 7,
        reasoningOutputTokens: 2,
        totalTokens: 19,
      },
      total: {
        inputTokens: 120,
        cachedInputTokens: 30,
        cacheWriteInputTokens: 0,
        outputTokens: 70,
        reasoningOutputTokens: 20,
        totalTokens: 190,
      },
      modelContextWindow: 400000,
    },
  });
  if (scenario === "linger-reply") linger();
  note("turn/completed", {
    threadId: "thread_1",
    turn:
      scenario === "late-error"
        ? { id: "turn_1", status: "failed", items: [], error: { message: "upstream failed" } }
        : { id: "turn_1", status: "completed", items: [] },
  });
}
