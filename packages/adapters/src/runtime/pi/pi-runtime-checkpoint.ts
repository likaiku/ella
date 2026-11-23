import type {
  Agent,
  AgentMessage,
  AgentTool,
  AgentToolResult,
} from "@earendil-works/pi-agent-core";
import type { JsonValue, Message } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { AgentRunRequest, AgentSteeringMessage } from "@ella/adapter-kit";
import {
  isTerminatingReplyResult,
  terminatingReplyText,
  uncertainEffectResult,
} from "../../approvals/approval-effect.js";
import type { RunToolCallIds } from "../../runs/turn/tool-call-ids.js";
import { runToolCallIds } from "../../runs/turn/tool-call-ids.js";
import type { ComputerModeCheckpoint, TurnCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import { unresolvedTurnCheckpointCalls } from "../../runs/turn/turn-checkpoint.js";
import { sanitizeError } from "./pi-runtime-errors.js";
import {
  isHistoryReply,
  toHistory,
  toPiImages,
  withoutSteeringMessages,
} from "./pi-runtime-history.js";
import type { TurnReplyState } from "./pi-runtime-turn-events.js";
import type { ToolCallBudget } from "./tools/pi-tool-budget.js";
import type { ToolHost } from "./tools/tool-adapter.js";

/** Paused calls the resume answers without running again, so their count is already spent. */
export const ANSWERED_ON_RESUME = new Set(["ask_user", "request_takeover"]);

export interface TurnCheckpointInput {
  messages: Message[];
  tools: readonly AgentTool[];
  /** Set while replaying a resume, which is always a sequential batch. */
  restoringCalls: boolean;
  pendingToolCallId: string;
  budget: ToolCallBudget;
  /** Already switched to the mode the turn is in when the checkpoint is written. */
  computerMode?: ComputerModeCheckpoint;
  provider: string;
  model: string;
  systemPrompt: string;
  historyMessageIds: string[];
}

/**
 * Assembles the internal checkpoint from the pieces the closure owns, so the shape of a saved
 * turn can be tested without starting a run.
 */
export function buildTurnCheckpoint(input: TurnCheckpointInput): TurnCheckpoint {
  const { messages, pendingToolCallId, budget } = input;
  const assistant = messages.findLast((message) => message.role === "assistant");
  const sequential =
    input.restoringCalls ||
    (assistant?.role === "assistant" &&
      assistant.content.some(
        (call) =>
          call.type === "toolCall" &&
          input.tools.find((tool) => tool.name === call.name)?.executionMode === "sequential",
      ));
  // A turn paused on a question or takeover gets its answer on resume without running
  // the call again, so the count it resumes with already includes that call.
  const answeredOnResume =
    assistant?.role === "assistant" &&
    assistant.content.some(
      (call) =>
        call.type === "toolCall" &&
        call.id === pendingToolCallId &&
        ANSWERED_ON_RESUME.has(call.name),
    );
  const toolCallCount = budget.count + (answeredOnResume ? 1 : 0);
  const run = budget.run;
  const runBudgetElapsedMs = Math.max(0, Date.now() - run.startedAt);
  return {
    version: 1 as const,
    ...(input.computerMode ? { computerMode: input.computerMode } : {}),
    provider: input.provider,
    model: input.model,
    systemPrompt: input.systemPrompt,
    pendingToolCallId,
    ...(toolCallCount > 0 && { toolCallCount }),
    ...(run.modelCalls > 0 && { modelCallCount: run.modelCalls }),
    ...(run.inputTokens > 0 && { inputTokens: run.inputTokens }),
    ...(run.outputTokens > 0 && { outputTokens: run.outputTokens }),
    ...(runBudgetElapsedMs > 0 && { runBudgetElapsedMs }),
    ...(run.sandboxCommands > 0 && { sandboxCommandCount: run.sandboxCommands }),
    ...(run.sandboxMs > 0 && { sandboxMs: run.sandboxMs }),
    executionMode: sequential ? ("sequential" as const) : ("parallel" as const),
    messages,
    historyMessageIds: input.historyMessageIds,
  };
}

/**
 * Adds the completed results a parallel batch's pause can include, which Pi publishes into its
 * state only after the whole batch, so a resumed sibling is never run twice.
 */
export function checkpointWithFinishedSiblings(
  checkpoint: TurnCheckpoint,
  pendingToolCallId: string,
  finishedResults: ReadonlyMap<string, Message>,
): TurnCheckpoint {
  const { messages } = checkpoint;
  const unresolved = new Set(unresolvedTurnCheckpointCalls(messages));
  const siblings = messages.flatMap((message) =>
    message.role === "assistant"
      ? message.content.flatMap((call) => {
          if (call.type !== "toolCall" || call.id === pendingToolCallId || !unresolved.has(call))
            return [];
          const result = finishedResults.get(call.id);
          return result ? [result] : [];
        })
      : [],
  );
  return { ...checkpoint, messages: [...checkpoint.messages, ...siblings] };
}

export interface ResumeReplayDeps {
  agent: Agent;
  history: Message[];
  restored: TurnCheckpoint;
  tools: readonly AgentTool[];
  request: AgentRunRequest;
  host: ToolHost;
  signal: AbortSignal;
  initialPrompt: string;
  initialSteering: AgentSteeringMessage[];
  representedHistoryIds: Set<string>;
  offeredToolNames: ReadonlySet<string>;
  deferredToolNames: ReadonlySet<string>;
  toolCallIds: RunToolCallIds;
  steeringText: (item: AgentSteeringMessage) => string;
  reply: TurnReplyState;
  appendMessage: (message: AgentMessage) => Promise<void> | undefined;
  setRestoringCalls: (value: boolean) => void;
}

/**
 * Completes the calls a saved turn left unresolved before the model runs again, then restores
 * the person's messages the saved transcript no longer holds. The executor still enforces
 * approved arguments, routes and idempotency, exactly as it does for a live call.
 */
export async function replayCheckpoint(deps: ResumeReplayDeps): Promise<void> {
  const { agent, history, restored, tools, request, host, signal, reply } = deps;
  // Complete unresolved calls before another model choice. The executor
  // still enforces canonical approved arguments, routes and idempotency.
  // A terminating result ends the resumed turn like the live one.
  let replayTerminated = false;
  const unresolved = new Set(unresolvedTurnCheckpointCalls(history));
  if (restored.executionMode !== "sequential") {
    for (const message of [...history]) {
      if (message.role !== "assistant") continue;
      for (const call of message.content) {
        if (
          call.type !== "toolCall" ||
          !unresolved.has(call) ||
          call.id === restored.pendingToolCallId
        )
          continue;
        agent.state.messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [
            {
              type: "text",
              text: JSON.stringify(uncertainEffectResult(call.name, call.arguments)),
            },
          ],
          isError: true,
          timestamp: Date.now(),
        });
        unresolved.delete(call);
      }
    }
  }
  deps.setRestoringCalls(true);
  for (const message of [...history]) {
    if (message.role !== "assistant") continue;
    for (const call of message.content) {
      if (call.type !== "toolCall" || !unresolved.has(call)) continue;
      const tool = tools.find((candidate) => candidate.name === call.name);
      if (!tool) throw new Error("Pending checkpoint tool is no longer available");
      const interaction =
        call.id === restored.pendingToolCallId && ANSWERED_ON_RESUME.has(call.name);
      let result: AgentToolResult<JsonValue | undefined>;
      try {
        signal.throwIfAborted();
        const args = validateToolArguments(tool, {
          ...call,
          arguments: (tool.prepareArguments?.(call.arguments) ??
            call.arguments) as typeof call.arguments,
        });
        result = interaction
          ? {
              ...request.resumeToolResult,
              content: request.resumeToolResult?.content ?? [
                { type: "text", text: deps.initialPrompt },
              ],
              details: undefined,
            }
          : await tool.execute(call.id, args, signal);
      } catch (error) {
        signal.throwIfAborted();
        result = {
          content: [
            {
              type: "text",
              text: sanitizeError(error instanceof Error ? error.message : String(error)),
            },
          ],
          details: {},
          isError: true,
        };
      }
      agent.state.messages.push({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: result.content,
        details: result.details,
        isError: result.isError ?? false,
        timestamp: Date.now(),
      });
      unresolved.delete(call);
      reply.toolCalls += 1;
      await deps.appendMessage(agent.state.messages.at(-1)!);
      if (host.pausePending || isTerminatingReplyResult(result)) {
        if (!host.pausePending) {
          // Replay must not run more calls or another model turn after the
          // result that already ended this turn; its reply is the final one.
          reply.terminatedReply = terminatingReplyText(result) ?? reply.terminatedReply;
          replayTerminated = true;
        }
        break;
      }
    }
    if (host.pausePending || replayTerminated) break;
  }
  deps.setRestoringCalls(false);
  if (host.pausePending || replayTerminated) return;
  const addedHistory = withoutSteeringMessages(request.history, deps.initialSteering).filter(
    (message) => message.id && !deps.representedHistoryIds.has(message.id),
  );
  const replayed = toHistory(
    addedHistory,
    "",
    undefined,
    deps.offeredToolNames,
    deps.deferredToolNames,
  );
  for (const id of runToolCallIds(replayed).used) deps.toolCallIds.used.add(id);
  agent.state.messages.push(...replayed);
  for (const message of addedHistory) if (message.id) deps.representedHistoryIds.add(message.id);
  for (const item of deps.initialSteering) {
    // Messages this run took up mid-turn stay its steering until it ends, and the
    // saved turn may already hold them.
    if (deps.representedHistoryIds.has(item.messageId)) continue;
    deps.representedHistoryIds.add(item.messageId);
    const images = toPiImages(item.images);
    agent.state.messages.push({
      role: "user",
      content: images.length
        ? [{ type: "text", text: deps.steeringText(item) }, ...images]
        : deps.steeringText(item),
      timestamp: Date.now(),
    });
  }
  // A run cannot continue from an assistant message. What trails here is this
  // bot's own earlier reply, which the restored transcript already carries; a
  // continue from its tool results would extend that old reply.
  for (let last = agent.state.messages.at(-1); isHistoryReply(last); ) {
    agent.state.messages.pop();
    last = agent.state.messages.at(-1);
  }
  reply.toolWorkPendingFinal = true;
  await agent.continue();
}
