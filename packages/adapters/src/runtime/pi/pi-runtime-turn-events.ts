import type { Agent, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { AgentRunRequest, ConnectorTool } from "@ella/adapter-kit";
import { isTerminatingReplyResult, terminatingReplyText } from "../../approvals/approval-effect.js";
import {
  CUT_REPLY_CONTINUATION_PROMPT,
  cutReplyAtLimitPrompt,
  SILENT_ALLOWED_TOOL_CONTINUATION_PROMPT,
  SILENT_TOOL_CONTINUATION_PROMPT,
} from "../../runs/assembly/continuation.prompt.js";
import { assistantText, messageHasToolCall, providerFailureText } from "./pi-runtime-errors.js";
import type { FallbackStreamState } from "./pi-runtime-fallback.js";
import {
  continuationRepeat,
  MAX_CONTINUATION_MARKER,
  MAX_CONTINUATION_OVERLAP,
  MAX_SELF_RECOVERIES_PER_RUN,
} from "./pi-runtime-fallback.js";
import { describeToolActivity } from "./tools/pi-tool-activity.js";
import type { EventQueue, ToolHost } from "./tools/tool-adapter.js";
import { redactAskUserDetailInMessage } from "./tools/tool-adapter.js";

/** Caps the internal follow-ups for providers that stop after a tool result. */
const MAX_SILENT_TOOL_CONTINUATIONS = 3;

/**
 * The reply as the turn builds it: shared by the event listener and the final outcome, which
 * decides what the person still needs to see.
 */
export interface TurnReplyState {
  streamed: string;
  toolCalls: number;
  terminatedReply: string | undefined;
  toolWorkPendingFinal: boolean;
  streamedBeforePendingFinal: number;
  outputCutFailed: boolean;
  joinDropped: string;
}

export function initialTurnReplyState(): TurnReplyState {
  return {
    streamed: "",
    toolCalls: 0,
    terminatedReply: undefined,
    toolWorkPendingFinal: false,
    streamedBeforePendingFinal: 0,
    outputCutFailed: false,
    joinDropped: "",
  };
}

export interface TurnEventDeps {
  queue: EventQueue;
  request: AgentRunRequest;
  host: ToolHost;
  agent: Agent;
  /** Read on every event: switching computer mode replaces the active fallback state. */
  getFallbackState: () => FallbackStreamState;
  toolsByAgentName: ReadonlyMap<string, ConnectorTool>;
  /** Pi publishes parallel results only after the whole batch; keep each finished one. */
  finishedCalls: Map<string, Message>;
  stopThinking: () => void;
  appendMessage: (message: AgentMessage) => Promise<void> | undefined;
  state: TurnReplyState;
}

/**
 * Owns the streamed reply, continuation joins and turn boundaries. The turn keeps the state it
 * reads at the end; this listener only feeds it.
 */
export function createTurnEvents(deps: TurnEventDeps) {
  const { queue, request, host, agent, state } = deps;
  const fallbackState = () => deps.getFallbackState();
  let currentMessageStreamed = "";
  let toolActivityShowing = false;
  let silentToolContinuations = 0;
  // A reply cut off by a dropped connection continues in the same bubble: no turn break,
  // and a continuation that starts by repeating the end of the cut text loses that repeat.
  let joinCutReply: { tail: string; held: string; requested: boolean } | undefined;
  let limitContinuation: { tail: string; start: number } | undefined;

  // What the last join dropped from the start of a continuation, which the completed
  // message still holds.
  const releaseJoin = () => {
    if (!joinCutReply) return;
    const { tail, held, requested } = joinCutReply;
    joinCutReply = undefined;
    state.joinDropped = held.slice(0, continuationRepeat(tail, held, requested));
    const text = held.slice(state.joinDropped.length);
    if (!text) return;
    state.streamed += text;
    queue.push({ type: "text", text });
  };

  const handler = async (event: AgentEvent) => {
    if (event.type === "tool_execution_end" && isTerminatingReplyResult(event.result)) {
      state.terminatedReply = terminatingReplyText(event.result) ?? state.terminatedReply;
    }
    if (event.type === "tool_execution_end" && !event.result.terminate) {
      deps.finishedCalls.set(event.toolCallId, {
        role: "toolResult",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        content: event.result.content,
        details: event.result.details,
        isError: event.isError,
        timestamp: Date.now(),
      } as Message);
    }
    if (event.type === "message_end") {
      deps.stopThinking();
      // Before any copy is kept: the recording below, and the checkpoint and provider
      // payloads that reuse this same message object.
      redactAskUserDetailInMessage(event.message, request.secrets);
      await deps.appendMessage(event.message);
    }
    if (event.type === "tool_execution_start") {
      deps.stopThinking();
      deps.finishedCalls.delete(event.toolCallId);
      if (host.toolCallBudget.exceeded) return;
      state.toolCalls += 1;
      // Live activity feedback: without this the thread shows a bare
      // "working…" for the whole tool call with nothing actionable.
      toolActivityShowing = true;
      queue.push({
        type: "progress",
        text: describeToolActivity(event.toolName, event.args, (name) =>
          deps.toolsByAgentName.get(name),
        ),
        activity: true,
      });
    }
    if (event.type === "message_start" && event.message.role === "assistant") {
      host.modelResponses = (host.modelResponses ?? 0) + 1;
      currentMessageStreamed = "";
      // A later assistant turn supersedes a terminating result's carried reply,
      // except the empty aborted message of a turn the result itself ended.
      if (event.message.stopReason !== "aborted") state.terminatedReply = undefined;
      if (!joinCutReply) state.joinDropped = "";
      // A later message (after a finished shell or steering, not only a tool call)
      // must not run its text straight on from the previous one.
      if (state.streamed && !joinCutReply) queue.push({ type: "turn" });
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      const delta = event.assistantMessageEvent.delta;
      if (delta) {
        if (toolActivityShowing) {
          // Real text replaces the activity line instead of appending to it.
          toolActivityShowing = false;
          queue.push({ type: "progress", text: "", activity: true });
        }
        currentMessageStreamed += delta;
        if (joinCutReply) {
          joinCutReply.held += delta;
          const decidable =
            Math.min(joinCutReply.tail.length, MAX_CONTINUATION_OVERLAP) + MAX_CONTINUATION_MARKER;
          if (joinCutReply.held.length > decidable) releaseJoin();
        } else {
          state.streamed += delta;
          queue.push({ type: "text", text: delta });
        }
      }
    }
    if (event.type === "turn_end") {
      const messageText = event.message.role === "assistant" ? assistantText(event.message) : "";
      const hasToolCalls = messageHasToolCall(event.message);
      const hasToolResults = event.toolResults.length > 0;

      // Text in a turn that also contains a tool call is narration, not a final
      // response. Keep the run alive until a later text-only turn answers the user.
      if (hasToolCalls && hasToolResults && !host.pausePending) {
        state.toolWorkPendingFinal = true;
        silentToolContinuations = 0;
        state.streamedBeforePendingFinal = state.streamed.length;
      } else if (state.toolWorkPendingFinal && !hasToolCalls && !hasToolResults) {
        const streamedFinal = state.streamed.slice(state.streamedBeforePendingFinal).trim();
        if (messageText.trim() || streamedFinal) {
          state.toolWorkPendingFinal = false;
          silentToolContinuations = 0;
          // A provider can put the answer only on the completed message after
          // narration already filled `streamed`, so message_end will not emit it.
          if (messageText.trim() && !streamedFinal) {
            state.streamed += messageText;
            queue.push({ type: "text", text: messageText });
          }
        } else if (
          // A provider failure is not an empty success. Do not schedule
          // another model turn that would hide the error.
          !providerFailureText(event.message) &&
          !host.pausePending &&
          silentToolContinuations < MAX_SILENT_TOOL_CONTINUATIONS
        ) {
          silentToolContinuations += 1;
          agent.followUp({
            role: "user",
            content: request.allowSilentEmpty
              ? SILENT_ALLOWED_TOOL_CONTINUATION_PROMPT
              : SILENT_TOOL_CONTINUATION_PROMPT,
            timestamp: Date.now(),
          });
        }
      }
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      const text = assistantText(event.message);
      // The completed text can hold more of a continuation than arrived as deltas, so its
      // repeat of the cut reply is judged on all of it.
      if (
        joinCutReply &&
        !messageHasToolCall(event.message) &&
        text.startsWith(joinCutReply.held)
      ) {
        joinCutReply.held = text;
        currentMessageStreamed = text;
      }
      releaseJoin();
      const streamedThisMessage = currentMessageStreamed;
      currentMessageStreamed = "";
      const continued = streamedThisMessage.length > 0 && text.startsWith(streamedThisMessage);
      const textToEmit = continued ? text.slice(streamedThisMessage.length) : text;
      const sincePendingFinal = state.streamed.slice(state.streamedBeforePendingFinal);
      const alreadyEmitted =
        !continued && (streamedThisMessage.includes(text) || sincePendingFinal.endsWith(text));
      if (textToEmit && !messageHasToolCall(event.message) && !alreadyEmitted) {
        state.streamed += textToEmit;
        queue.push({ type: "text", text: textToEmit });
      } else if (text && !state.streamed) {
        state.streamed = text;
        queue.push({ type: "text", text });
      }
      let cutBy = fallbackState().cutReplies?.get(event.message.content);
      let tail = text;
      // A normal stop only finishes the cut reply if the join added new text.
      if (
        limitContinuation &&
        !messageHasToolCall(event.message) &&
        event.message.stopReason === "stop" &&
        !state.streamed.slice(limitContinuation.start).trim() &&
        !cutBy
      ) {
        if (fallbackState().selfRecoveries >= MAX_SELF_RECOVERIES_PER_RUN) {
          state.outputCutFailed = true;
        } else {
          fallbackState().selfRecoveries += 1;
          cutBy = "limit";
          tail = limitContinuation.tail;
        }
      }
      limitContinuation = undefined;
      if (cutBy) {
        limitContinuation = cutBy === "limit" ? { tail, start: state.streamed.length } : undefined;
        joinCutReply = { tail, held: "", requested: cutBy === "limit" };
        agent.followUp({
          role: "user",
          content: cutBy === "limit" ? cutReplyAtLimitPrompt(tail) : CUT_REPLY_CONTINUATION_PROMPT,
          timestamp: Date.now(),
        });
      }
    }
  };

  return {
    subscribe: () => agent.subscribe(handler),
    releaseJoin,
    hasPendingJoin: () => joinCutReply !== undefined,
  };
}
