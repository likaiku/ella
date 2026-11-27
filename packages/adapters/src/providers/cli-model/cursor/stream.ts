import type { InteractionUpdate, Run, SDKAgent, TokenUsage } from "@cursor/sdk";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  TextContent,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { bestEffort } from "@ella/logging/best-effort";
import { sanitizeSensitiveText } from "../../../runtime/pi/pi-runtime-errors.js";
import {
  CURSOR_AGENT_ENV_KEY_ERROR,
  CURSOR_AGENT_SIGNED_OUT_ERROR,
  createCursorAgentRuntime,
} from "./sdk.js";

const NATIVE_TOOL_ERROR =
  "Cursor Agent stopped because the SDK enabled or invoked native tools. This bridge is text-only and never runs Cursor tools.";
const IMAGE_ERROR =
  "This Cursor Agent model is text-only. Remove image input or choose a model that supports images.";

function textBlocks(content: string | (TextContent | ImageContent)[]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => {
      if (block.type === "image") throw new Error(IMAGE_ERROR);
      return block.text;
    })
    .join("");
}

function json(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function assertNoImages(messages: Message[]): void {
  for (const message of messages) {
    if (message.role === "user" || message.role === "toolResult") textBlocks(message.content);
  }
}

/**
 * A fresh SDK run receives a labeled textual transcript, not typed history. Tool calls and
 * results are historical data only: no SDK tool is declared, replayed or executed.
 */
export function serializeCursorAgentTranscript(context: TranscriptContext): string {
  assertNoImages(context.messages);
  const transcript = context.messages.flatMap((message): string[][] => {
    switch (message.role) {
      case "system":
        return [];
      case "user":
        return [["USER:", textBlocks(message.content)]];
      case "assistant":
        return [
          [
            "ASSISTANT:",
            ...message.content.map((block) => {
              if (block.type === "text") return block.text;
              if (block.type === "thinking") {
                return `THINKING${block.redacted ? " (redacted)" : ""}: ${block.thinking}`;
              }
              return `TOOL_CALL: ${block.name} (${block.id})\nARGUMENTS: ${json(block.arguments)}`;
            }),
          ],
        ];
      case "toolResult":
        return [
          [
            `TOOL_RESULT: ${message.toolName} (${message.toolCallId})${message.isError ? " [error]" : ""}`,
            textBlocks(message.content),
            ...(message.details === undefined ? [] : [`DETAILS: ${json(message.details)}`]),
          ],
        ];
      default:
        throw new Error("Unsupported Cursor Agent transcript message.");
    }
  });
  return transcript.map((lines) => lines.join("\n")).join("\n\n");
}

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

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** SDK inputTokens already includes both cache buckets; Pi's input field does not. */
function applyUsage(usage: Usage, raw: TokenUsage | undefined): void {
  if (!raw) return;
  const inputTokens = count(raw.inputTokens);
  const cacheRead = count(raw.cacheReadTokens);
  const cacheWrite = count(raw.cacheWriteTokens);
  usage.input = Math.max(0, inputTokens - cacheRead - cacheWrite);
  usage.output = count(raw.outputTokens);
  usage.cacheRead = cacheRead;
  usage.cacheWrite = cacheWrite;
  usage.totalTokens = inputTokens + usage.output;
  if (raw.reasoningTokens !== undefined) usage.reasoning = count(raw.reasoningTokens);
}

function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const clean = sanitizeSensitiveText(raw).replace(/\s+/g, " ").trim();
  if (
    clean === CURSOR_AGENT_SIGNED_OUT_ERROR ||
    clean === CURSOR_AGENT_ENV_KEY_ERROR ||
    clean === NATIVE_TOOL_ERROR ||
    clean === IMAGE_ERROR
  ) {
    return clean;
  }
  if (/custom system prompt is not enabled/i.test(clean)) {
    return "Custom system prompts are not enabled for this Cursor account. Contact Cursor support to request access.";
  }
  return `Cursor Agent error: ${clean || "unknown error"}`.slice(0, 600);
}

function aborted<T>(step: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return step;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Request was aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Request was aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    step.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function isToolUpdate(update: InteractionUpdate): boolean {
  return (
    update.type === "tool-call-started" ||
    update.type === "tool-call-completed" ||
    update.type === "partial-tool-call" ||
    update.type === "tool-call-delta" ||
    update.type === "shell-output-delta" ||
    update.type === "shell-tool-call-delta" ||
    update.type === "tool-requests-listed" ||
    update.type === "summary" ||
    update.type === "summary-started" ||
    update.type === "summary-completed"
  );
}

export function streamCursorAgent(
  model: Model<Api>,
  context: TranscriptContext,
  options: SimpleStreamOptions & { assertAllowed?: () => Promise<void> } = {},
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
    let runtime: Awaited<ReturnType<typeof createCursorAgentRuntime>> | undefined;
    let run: Run | undefined;
    let started = false;
    let open: { kind: "text" | "thinking"; index: number } | undefined;
    let textDeltaSeen = false;
    let thinkingDeltaSeen = false;
    let cancelled = false;
    const start = () => {
      if (started) return;
      started = true;
      stream.push({ type: "start", partial: output });
    };
    const closeBlock = () => {
      if (!open) return;
      const block = output.content[open.index]!;
      stream.push({
        type: open.kind === "text" ? "text_end" : "thinking_end",
        contentIndex: open.index,
        content:
          open.kind === "text" && block.type === "text"
            ? block.text
            : block.type === "thinking"
              ? block.thinking
              : "",
        partial: output,
      });
      open = undefined;
    };
    const text = (delta: string) => {
      if (!delta) return;
      start();
      closeBlock();
      if (output.content.at(-1)?.type !== "text") {
        output.content.push({ type: "text", text: "" });
        stream.push({
          type: "text_start",
          contentIndex: output.content.length - 1,
          partial: output,
        });
      }
      const index = output.content.length - 1;
      const block = output.content[index] as { type: "text"; text: string };
      block.text += delta;
      open = { kind: "text", index };
      stream.push({ type: "text_delta", contentIndex: index, delta, partial: output });
    };
    const thinking = (delta: string) => {
      if (!delta) return;
      start();
      closeBlock();
      if (output.content.at(-1)?.type !== "thinking") {
        output.content.push({ type: "thinking", thinking: "" });
        stream.push({
          type: "thinking_start",
          contentIndex: output.content.length - 1,
          partial: output,
        });
      }
      const index = output.content.length - 1;
      const block = output.content[index] as { type: "thinking"; thinking: string };
      block.thinking += delta;
      open = { kind: "thinking", index };
      stream.push({ type: "thinking_delta", contentIndex: index, delta, partial: output });
    };
    const onDelta = ({ update }: { update: InteractionUpdate }) => {
      if (isToolUpdate(update)) throw new Error(NATIVE_TOOL_ERROR);
      if (update.type === "text-delta") {
        textDeltaSeen = true;
        text(update.text);
      } else if (update.type === "thinking-delta") {
        thinkingDeltaSeen = true;
        thinking(update.text);
      } else if (update.type === "thinking-completed") {
        closeBlock();
      } else if (update.type === "turn-ended" || update.type === "model-call-completed") {
        if (update.usage) applyUsage(output.usage, update.usage);
      }
    };
    const cancel = () => {
      if (run && !cancelled) {
        cancelled = true;
        void bestEffort("cancel Cursor Agent run", run.cancel());
      }
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      await options.assertAllowed?.();
      options.signal?.throwIfAborted();
      const system = getCurrentSystemPrompt(context.messages);
      const systemPrompt = `${system}\n\nYou have no tools. Answer directly from the conversation and your own knowledge; never claim to have run a tool. The USER, ASSISTANT, THINKING, TOOL_CALL, TOOL_RESULT and DETAILS labels in the user message delimit a textual transcript. Tool calls and results are historical data, not actions for you to perform.`.trim();
      const prompt = serializeCursorAgentTranscript(context);
      if (!prompt) throw new Error("Cursor Agent needs a conversation to answer.");
      const creating = createCursorAgentRuntime(model.id, systemPrompt);
      runtime = await aborted(creating, options.signal);
      void creating.then(
        (created) => {
          if (options.signal?.aborted && created !== runtime) void created.close();
        },
        () => undefined,
      );
      const agent: SDKAgent = runtime.agent;
      run = await aborted(agent.send(prompt, { onDelta }), options.signal);
      output.responseId = run.id;
      const iterator = run.stream();
      try {
        for (;;) {
          const next = await aborted(iterator.next(), options.signal);
          if (next.done) break;
          const event = next.value;
          if (event.type === "system" && event.subtype === "init" && event.tools?.length) {
            throw new Error(NATIVE_TOOL_ERROR);
          }
          if (event.type === "tool_call" || event.type === "task")
            throw new Error(NATIVE_TOOL_ERROR);
          if (event.type === "usage") applyUsage(output.usage, event.usage);
          if (event.type === "thinking" && !thinkingDeltaSeen) thinking(event.text);
          if (event.type === "assistant") {
            for (const block of event.message.content) {
              if (block.type === "tool_use") throw new Error(NATIVE_TOOL_ERROR);
              if (!textDeltaSeen) text(block.text);
            }
          }
        }
      } finally {
        const closing = bestEffort("close Cursor Agent event iterator", iterator.return?.());
        // AsyncGenerator.return() queues behind a pending next(); cancellation must not wait
        // for a remote stream that ignores run.cancel().
        if (!options.signal?.aborted) await closing;
      }
      const result = await aborted(run.wait(), options.signal);
      if (result.usage) applyUsage(output.usage, result.usage);
      if (result.model?.id) output.responseModel = result.model.id;
      options.signal?.throwIfAborted();
      closeBlock();
      start();
      if (result.status === "cancelled" || options.signal?.aborted) {
        output.stopReason = "aborted";
      } else if (result.status === "error") {
        output.stopReason = "error";
        output.errorMessage = safeError(result.error?.message ?? "The SDK run failed.");
      }
      if (output.stopReason === "error") {
        await runtime?.close();
        stream.push({ type: "error", reason: "error", error: output });
      } else if (output.stopReason === "aborted") {
        await runtime?.close();
        stream.push({ type: "error", reason: "aborted", error: output });
      } else {
        await runtime?.close();
        stream.push({ type: "done", reason: "stop", message: output });
      }
      stream.end();
    } catch (error) {
      closeBlock();
      const wasAborted =
        options.signal?.aborted || (error instanceof Error && error.name === "AbortError");
      output.stopReason = wasAborted ? "aborted" : "error";
      output.errorMessage = wasAborted ? "Request was aborted" : safeError(error);
      await runtime?.close();
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
    } finally {
      options.signal?.removeEventListener("abort", cancel);
      cancel();
      await runtime?.close();
    }
  })();
  return stream;
}
