import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  ImageContent,
  Model,
  SimpleStreamOptions,
  TextContent,
  ToolCall,
  ToolResultMessage,
  TranscriptContext,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { abortableDelay, anySignal, deadlineSignal, withAbort } from "@ella/core";
import { bestEffort } from "@ella/logging/best-effort";
import type { PersonalCliAccessCheck } from "../../../cli-models/personal-access.js";
import { sanitizeSensitiveText } from "../../../runtime/pi/pi-runtime-errors.js";
import { modelStreamIdleTimeoutMs } from "../../../runtime/pi/pi-runtime-limits.js";
import type { CodexRpc, RpcMessage } from "./cli.js";
import { CODEX_CLI_NOT_INSTALLED_ERROR, checkCodexVersion, openCodex, rpcError } from "./cli.js";

export interface CodexCliStreamOptions extends SimpleStreamOptions {
  assertAllowed?: PersonalCliAccessCheck;
}

type Block = Record<string, unknown>;
const STARTUP_TIMEOUT_MS = 30_000;
const INTERRUPT_TIMEOUT_MS = 2_000;
const EFFORT: Record<NonNullable<SimpleStreamOptions["reasoning"]>, string> = {
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};
const NATIVE_FEATURES = [
  "shell_tool",
  "unified_exec",
  "unified_exec_tty",
  "view_image",
  "sleep_tool",
  "apply_patch_freeform",
  "web_search_request",
  "web_search_cached",
  "standalone_web_search",
  "multi_agent",
  "multi_agent_v2",
  "apps",
  "code_mode",
  "code_mode_host",
] as const;
const NATIVE_ITEMS: Record<string, string> = {
  commandExecution: "native command",
  fileChange: "native patch",
  mcpToolCall: "native MCP",
  webSearch: "native web search",
  imageView: "native image view",
  collabAgentToolCall: "native subagent",
};
const SAFE_ITEM_TYPES = new Set(["userMessage", "agentMessage", "reasoning"]);

function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function applyLastUsage(usage: Usage, raw: unknown): void {
  const last = object(object(raw).last);
  const input = number(last.inputTokens);
  const cached = number(last.cachedInputTokens);
  usage.input = Math.max(0, input - cached);
  usage.cacheRead = cached;
  usage.cacheWrite = number(last.cacheWriteInputTokens);
  usage.output = number(last.outputTokens);
  usage.reasoning = number(last.reasoningOutputTokens);
  usage.totalTokens = number(last.totalTokens, input + usage.output);
}

function assertNoNativeConfig(raw: unknown): void {
  const config = object(raw);
  const features = object(config.features);
  for (const key of NATIVE_FEATURES) {
    const value = features[key];
    if (value === true || object(value).enabled === true) {
      throw new Error(`Codex native tools or MCP servers are enabled (${key}).`);
    }
  }
  if (Object.keys(object(config.mcp_servers)).length) {
    throw new Error("Codex native tools or MCP servers are enabled (mcp_servers).");
  }
  const tools = object(config.tools);
  for (const key of ["web_search", "view_image"]) {
    const value = tools[key];
    if (value === true || object(value).enabled === true) {
      throw new Error(
        "Codex native tools or MCP servers are enabled (web search or image viewing).",
      );
    }
  }
  if (config.web_search !== undefined && config.web_search !== "disabled") {
    throw new Error("Codex native tools or MCP servers are enabled (web search or image viewing).");
  }
  if (config.sandbox_mode !== undefined && config.sandbox_mode !== "read-only") {
    throw new Error("Codex did not keep the read-only sandbox.");
  }
}

function assertReadOnlySandbox(raw: unknown): void {
  const sandbox = object(raw);
  if (sandbox.type !== "readOnly" || sandbox.networkAccess !== false) {
    throw new Error("Codex did not keep the read-only sandbox with network access disabled.");
  }
}

function normalizeCallId(id: string): string {
  return `call_${createHash("sha256").update(id).digest("hex")}`;
}

function imageBlock(image: ImageContent): Block {
  return { type: "input_image", image_url: `data:${image.mimeType};base64,${image.data}` };
}

function contentBlocks(content: string | (TextContent | ImageContent)[]): Block[] {
  if (typeof content === "string") return content ? [{ type: "input_text", text: content }] : [];
  return content.flatMap((block) =>
    block.type === "image"
      ? [imageBlock(block)]
      : block.text
        ? [{ type: "input_text", text: block.text }]
        : [],
  );
}

function userInput(content: string | (TextContent | ImageContent)[]) {
  return contentBlocks(content).map(
    (block): Block =>
      block.type === "input_text"
        ? { type: "text", text: block.text, textElements: [] }
        : { type: "image", url: block.image_url },
  );
}

function responsesHistory(
  context: TranscriptContext,
  model: Model<Api>,
): {
  history: Block[];
  current: Block[];
} {
  const messages = transformMessages(context.messages, model, normalizeCallId);
  const last = messages.at(-1);
  if (last?.role !== "user")
    throw new Error("Codex can only answer a conversation ending with a user message.");
  const current = userInput((last as UserMessage).content);
  if (!current.length) throw new Error("Codex requires non-empty current user input.");
  const history: Block[] = [];
  for (const message of messages.slice(0, -1)) {
    if (message.role === "user") {
      const content = contentBlocks(message.content);
      if (content.length) history.push({ role: "user", content });
    } else if (message.role === "assistant") {
      const content = message.content.flatMap((block): Block[] => {
        if (block.type === "text")
          return block.text ? [{ type: "output_text", text: block.text }] : [];
        if (block.type === "toolCall")
          return [
            {
              type: "function_call",
              call_id: normalizeCallId(block.id),
              name: block.name,
              arguments: JSON.stringify(block.arguments ?? {}),
            },
          ];
        // Pi thinking signatures belong to another model and are not OpenAI encrypted content.
        return [];
      });
      if (content.length) history.push({ role: "assistant", content });
    } else if (message.role === "toolResult") {
      history.push({
        type: "function_call_output",
        call_id: normalizeCallId(message.toolCallId),
        output: contentBlocks((message as ToolResultMessage).content),
      });
    }
  }
  return { history, current };
}

class Aborted extends Error {}
class IdleTimeout extends Error {}

/** A silence deadline that is replaced whenever Codex reports progress. */
class Idle {
  private controller?: AbortController;
  private reject?: (error: Error) => void;
  constructor(
    private readonly ms: number,
    private readonly signal?: AbortSignal,
  ) {}

  private arm(): void {
    this.controller?.abort();
    this.controller = new AbortController();
    const controller = this.controller;
    const combined = anySignal(
      this.signal ? [this.signal, controller.signal] : [controller.signal],
    );
    abortableDelay(this.ms, combined).then(() => {
      if (controller.signal.aborted) return;
      if (this.signal?.aborted) this.reject?.(new Aborted("Request was aborted"));
      else this.reject?.(new IdleTimeout("Codex stopped responding. Try again."));
    });
  }

  touch(): void {
    if (this.ms > 0) this.arm();
  }

  async wait<T>(promise: Promise<T>): Promise<T> {
    if (this.ms <= 0) {
      return this.signal ? withAbort(promise, this.signal, "Request was aborted") : promise;
    }
    const timeout = new Promise<never>((_, reject) => {
      this.reject = reject;
    });
    this.arm();
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      this.controller?.abort();
      this.reject = undefined;
    }
  }

  async request<T>(rpc: CodexRpc, method: string, params: Record<string, unknown>): Promise<T> {
    this.touch();
    return this.wait<T>(rpc.request(method, params) as Promise<T>);
  }
}

function assertSafeItem(raw: unknown): void {
  const item = object(raw);
  const type = typeof item.type === "string" ? item.type : "unknown";
  if (!SAFE_ITEM_TYPES.has(type)) {
    throw new Error(
      `Codex attempted ${NATIVE_ITEMS[type] ?? `unknown native item ${type}`}; Ella does not allow Codex to execute tools.`,
    );
  }
}

/** Codex is only the model. Ella owns history, tool execution, approvals and the next Pi step. */
export function streamCodexCli(
  model: Model<Api>,
  context: TranscriptContext,
  options: CodexCliStreamOptions = {},
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const output: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage(),
    stopReason: "stop",
    timestamp: Date.now(),
  };
  void (async () => {
    let rpc: CodexRpc | undefined;
    let files: string | undefined;
    const stop = () => rpc?.stop();
    options.signal?.addEventListener("abort", stop, { once: true });
    let started = false;
    let settled = false;
    let idle: Idle | undefined;
    let startupSignal: AbortSignal | undefined;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let interrupting: Promise<void> | undefined;
    const earlyEvents: { kind: "notification" | "request"; message: RpcMessage }[] = [];
    const text = new Map<string, { index: number; summaryIndex: number }>();
    const thinking = new Map<string, { index: number; summaryIndex: number }>();
    let resolveFinished!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve;
    });
    const start = () => {
      if (started) return;
      started = true;
      stream.push({ type: "start", partial: output });
    };
    const closeBlock = (kind: "text" | "thinking", itemId: string) => {
      const open = (kind === "text" ? text : thinking).get(itemId);
      if (!open) return;
      (kind === "text" ? text : thinking).delete(itemId);
      const block = output.content[open.index]!;
      if (block.type === "text")
        stream.push({
          type: "text_end",
          contentIndex: open.index,
          content: block.text,
          partial: output,
        });
      else if (block.type === "thinking")
        stream.push({
          type: "thinking_end",
          contentIndex: open.index,
          content: block.thinking,
          partial: output,
        });
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      start();
      for (const id of [...text.keys()]) closeBlock("text", id);
      for (const id of [...thinking.keys()]) closeBlock("thinking", id);
      if (output.stopReason === "error")
        stream.push({ type: "error", reason: "error", error: output });
      else
        stream.push({
          type: "done",
          reason: output.stopReason as "stop" | "length" | "toolUse",
          message: output,
        });
      stream.end();
      resolveFinished();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      const aborted = options.signal?.aborted || error instanceof Aborted;
      output.stopReason = aborted ? "aborted" : "error";
      output.errorMessage = aborted
        ? "Request was aborted"
        : (error as NodeJS.ErrnoException)?.code === "ENOENT"
          ? CODEX_CLI_NOT_INSTALLED_ERROR
          : error instanceof Error
            ? sanitizeSensitiveText(error.message)
            : String(error);
      settled = true;
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
      resolveFinished();
    };
    const handoff = (message: RpcMessage) => {
      if (settled) return;
      const params = object(message.params);
      if (
        params.threadId !== threadId ||
        params.turnId !== turnId ||
        typeof params.tool !== "string" ||
        typeof params.callId !== "string"
      ) {
        throw new Error("Codex sent an invalid dynamic tool request.");
      }
      if (!getCurrentTools(context.messages).some((tool) => tool.name === params.tool)) {
        throw new Error(`Codex requested an unoffered dynamic tool: ${params.tool}.`);
      }
      start();
      const index = output.content.length;
      const toolCall: ToolCall = {
        type: "toolCall",
        id: params.callId,
        name: params.tool,
        arguments: object(params.arguments) as ToolCall["arguments"],
      };
      output.content.push(toolCall);
      output.stopReason = "toolUse";
      stream.push({ type: "toolcall_start", contentIndex: index, partial: output });
      stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: output });
      // Deliberately do not answer message.id. Ella executes this call and replays it in a new turn.
      interrupting = rpc?.interrupt(threadId!, turnId!);
      finish();
    };
    const notification = async (message: RpcMessage) => {
      if (settled || !message.method) return;
      idle?.touch();
      const params = object(message.params);
      if (params.turnId !== undefined && params.turnId !== turnId) return;
      if (message.method === "thread/tokenUsage/updated") {
        applyLastUsage(output.usage, params.tokenUsage);
        return;
      }
      if (message.method === "error") {
        if (params.willRetry !== true) {
          const error = object(params.error);
          throw rpcError({
            error: { message: String(error.message ?? "Codex turn failed."), data: error },
          });
        }
        return;
      }
      if (message.method === "item/agentMessage/delta") {
        const itemId = String(params.itemId ?? "");
        let open = text.get(itemId);
        if (!open) {
          start();
          open = { index: output.content.length, summaryIndex: 0 };
          output.content.push({ type: "text", text: "" });
          text.set(itemId, open);
          stream.push({ type: "text_start", contentIndex: open.index, partial: output });
        }
        const block = output.content[open.index]!;
        if (block.type !== "text") return;
        const delta = String(params.delta ?? "");
        block.text += delta;
        stream.push({ type: "text_delta", contentIndex: open.index, delta, partial: output });
        return;
      }
      if (
        message.method === "item/reasoning/summaryText/delta" ||
        message.method === "item/reasoning/summaryTextPart/delta"
      ) {
        const itemId = String(params.itemId ?? "");
        const summaryIndex = number(params.summaryIndex);
        let open = thinking.get(itemId);
        if (!open) {
          start();
          open = { index: output.content.length, summaryIndex };
          output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
          thinking.set(itemId, open);
          stream.push({ type: "thinking_start", contentIndex: open.index, partial: output });
        }
        const block = output.content[open.index]!;
        if (block.type !== "thinking") return;
        const delta = `${summaryIndex > open.summaryIndex ? "\n" : ""}${String(params.delta ?? "")}`;
        open.summaryIndex = summaryIndex;
        block.thinking += delta;
        stream.push({ type: "thinking_delta", contentIndex: open.index, delta, partial: output });
        return;
      }
      if (message.method === "item/completed" || message.method === "item/started") {
        const item = object(params.item);
        assertSafeItem(item);
        const itemId = String(item.id ?? "");
        if (message.method === "item/completed" && item.type === "agentMessage") {
          const final = String(item.text ?? "");
          const open = text.get(itemId);
          if (!open) {
            start();
            const index = output.content.length;
            output.content.push({ type: "text", text: "" });
            text.set(itemId, { index, summaryIndex: 0 });
            stream.push({ type: "text_start", contentIndex: index, partial: output });
          }
          const entry = text.get(itemId)!;
          const block = output.content[entry.index]!;
          if (block.type === "text" && !final.startsWith(block.text)) block.text = "";
          if (block.type === "text") {
            const delta = final.slice(block.text.length);
            if (delta) {
              block.text += delta;
              stream.push({
                type: "text_delta",
                contentIndex: entry.index,
                delta,
                partial: output,
              });
            }
          }
          closeBlock("text", itemId);
        } else if (message.method === "item/completed" && item.type === "reasoning") {
          const final = (Array.isArray(item.summary) ? item.summary : []).join("\n");
          const open = thinking.get(itemId);
          if (!open && final) {
            start();
            const index = output.content.length;
            output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
            thinking.set(itemId, { index, summaryIndex: 0 });
            stream.push({ type: "thinking_start", contentIndex: index, partial: output });
          }
          const entry = thinking.get(itemId);
          const block = entry ? output.content[entry.index] : undefined;
          if (block?.type === "thinking") {
            if (!final.startsWith(block.thinking)) block.thinking = "";
            const delta = final.slice(block.thinking.length);
            if (delta) {
              block.thinking += delta;
              stream.push({
                type: "thinking_delta",
                contentIndex: entry!.index,
                delta,
                partial: output,
              });
            }
          }
          closeBlock("thinking", itemId);
        }
        return;
      }
      if (message.method === "turn/completed") {
        const turn = object(params.turn);
        for (const item of Array.isArray(turn.items) ? turn.items : []) assertSafeItem(item);
        if (turn.status === "failed")
          throw String(object(turn.error).message ?? "Codex turn failed.");
        if (turn.status === "interrupted" && output.stopReason !== "toolUse") {
          if (options.signal?.aborted) throw new Aborted("Request was aborted");
          output.stopReason = "aborted";
        } else if (turn.status !== "completed" && turn.status !== "interrupted") {
          throw new Error(`Codex turn has unexpected status ${String(turn.status)}.`);
        }
        finish();
        return;
      }
      if (
        message.method.startsWith("item/") &&
        ![
          "item/agentMessage/delta",
          "item/reasoning/summaryText/delta",
          "item/reasoning/summaryTextPart/delta",
          "item/reasoning/summaryPartAdded",
          "item/started",
          "item/completed",
        ].includes(message.method)
      ) {
        throw new Error(`Codex sent a native or unknown item notification: ${message.method}.`);
      }
    };
    try {
      const refusal = await options.assertAllowed?.();
      if (refusal) throw new Error(refusal);
      options.signal?.throwIfAborted();
      const { history, current } = responsesHistory(context, model);
      const system = getCurrentSystemPrompt(context.messages);
      const tools = getCurrentTools(context.messages);
      files = await mkdtemp(join(await realpath(tmpdir()), "ella-codex-request-"));
      const cwd = join(files, "cwd");
      await mkdir(cwd, { mode: 0o700 });
      await checkCodexVersion(cwd, options.signal);
      options.signal?.throwIfAborted();
      startupSignal = deadlineSignal(STARTUP_TIMEOUT_MS, options.signal);
      idle = new Idle(0, startupSignal);
      rpc = await openCodex(cwd, startupSignal, {
        serverRequest: async (message) => {
          idle?.touch();
          if (message.method !== "item/tool/call")
            throw new Error(`Codex sent an unknown server request: ${message.method}.`);
          if (!turnId && typeof object(message.params).turnId === "string") {
            earlyEvents.push({ kind: "request", message });
            return;
          }
          handoff(message);
        },
        notification: async (message) => {
          if (!turnId && typeof object(message.params).turnId === "string") {
            earlyEvents.push({ kind: "notification", message });
            return;
          }
          await notification(message);
        },
        failure: fail,
      });
      // Account details are intentionally discarded; only the presence of sign-in is inspected.
      const account = await idle.request<{ account?: unknown; requiresOpenaiAuth?: boolean }>(
        rpc,
        "account/read",
        { refreshToken: false },
      );
      if (!account.account && account.requiresOpenaiAuth !== false)
        throw new Error("Codex is not signed in.");
      const config = object(await idle.request(rpc, "config/read", { cwd, includeLayers: false }));
      assertNoNativeConfig(config.config);
      const startedThread = object(
        await idle.request(rpc, "thread/start", {
          model: model.id,
          modelProvider: "openai",
          cwd,
          approvalPolicy: "never",
          sandbox: "read-only",
          ephemeral: true,
          baseInstructions: system,
          developerInstructions: system,
          dynamicTools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters,
          })),
          config: {
            features: Object.fromEntries(NATIVE_FEATURES.map((key) => [key, false])),
            mcp_servers: {},
            tools: { web_search: false, view_image: false },
            web_search: "disabled",
            sandbox_mode: "read-only",
            notify: [],
          },
        }),
      );
      threadId = String(object(startedThread.thread).id ?? "");
      if (!threadId) throw new Error("Codex did not return a thread id.");
      assertReadOnlySandbox(startedThread.sandbox);
      if (history.length)
        await idle.request(rpc, "thread/inject_items", { threadId, items: history });
      const turn = object(
        await idle.request(rpc, "turn/start", {
          threadId,
          input: current,
          cwd,
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly", networkAccess: false },
          ...(model.reasoning && options.reasoning ? { effort: EFFORT[options.reasoning] } : {}),
          summary: "auto",
        }),
      );
      turnId = String(object(turn.turn).id ?? "");
      if (!turnId) throw new Error("Codex did not return a turn id.");
      output.responseId = turnId;
      for (const event of earlyEvents.splice(0)) {
        try {
          if (event.kind === "notification") await notification(event.message);
          else handoff(event.message);
        } catch (error) {
          fail(error);
        }
        if (settled) break;
      }
      idle = new Idle(modelStreamIdleTimeoutMs(), options.signal);
      await idle.wait(finished);
      if (interrupting)
        await bestEffort(
          "acknowledge Codex turn interrupt",
          withAbort(interrupting, deadlineSignal(INTERRUPT_TIMEOUT_MS, options.signal)),
        );
    } catch (error) {
      fail(error);
    } finally {
      options.signal?.removeEventListener("abort", stop);
      rpc?.stop();
      if (files)
        await bestEffort(
          "remove Codex request directory",
          rm(files, { recursive: true, force: true }),
        );
    }
  })();
  return stream;
}
