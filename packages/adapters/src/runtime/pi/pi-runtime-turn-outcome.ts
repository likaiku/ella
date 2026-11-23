import type { Agent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentRunRequest } from "@ella/adapter-kit";
import { ModelOutputError } from "@ella/adapter-kit";
import {
  MISSING_TOOL_FINAL_RESPONSE_ERROR,
  MODEL_OUTPUT_CUT_ERROR,
  modelFallbackFailure,
} from "@ella/core";
import type { RejectedProviderRequest } from "../provider-request-shape.js";
import { attachRejectedRequests } from "../provider-request-shape.js";
import {
  assistantText,
  messageHasToolCall,
  modelFailure,
  providerFailureText,
  sanitizeProviderError,
} from "./pi-runtime-errors.js";
import type { FallbackStreamState } from "./pi-runtime-fallback.js";
import type { RuntimeModelTarget } from "./pi-runtime-models.js";
import { modelTargetKey, sameModelTarget } from "./pi-runtime-models.js";
import type { TurnReplyState } from "./pi-runtime-turn-events.js";
import { runBudgetExceededMessage } from "./tools/pi-run-budget.js";
import type { EventQueue, ToolHost } from "./tools/tool-adapter.js";

export interface TurnOutcomeDeps {
  queue: EventQueue;
  request: AgentRunRequest;
  host: ToolHost;
  agent: Agent;
  signal: AbortSignal;
  fallbackState: FallbackStreamState;
  activeStreamTarget: RuntimeModelTarget;
  providerFailures: WeakMap<AssistantMessage["content"], boolean>;
  rejectedRequests: RejectedProviderRequest[];
  reply: TurnReplyState;
  /** Whether ending now would leave the person nothing at all. */
  wouldEndEmpty: () => boolean;
}

/**
 * Decides how the turn ends: a budget or provider failure, the reply a terminating tool result
 * carried, narration with no answer, or the streamed text. Emits the closing events.
 */
export function finishTurnOutcome(deps: TurnOutcomeDeps): void {
  const { queue, request, host, agent, signal, fallbackState, activeStreamTarget, reply } = deps;
  // Budget abort stops the agent underneath the model, which leaves
  // errorMessage set. Treat that as a soft stop so the turn still ends
  // with a durable assistant message instead of a failed run.
  const exhausted = host.toolCallBudget.run.exhausted;
  const budgetExceeded = host.toolCallBudget.exceeded || exhausted !== undefined;
  const terminalMessage = agent.state.messages.at(-1);
  // pi-agent-core records provider failures as an empty assistant message and
  // still resolves the run; state.errorMessage misses length stops and failures
  // that never landed on state.
  const providerFailure =
    !budgetExceeded && terminalMessage ? providerFailureText(terminalMessage) : undefined;
  const error = reply.outputCutFailed
    ? MODEL_OUTPUT_CUT_ERROR
    : agent.state.errorMessage || providerFailure;
  // A turn ended at a terminating tool result leaves the abort's message on the
  // agent; the reply that result carries is the answer, not a failure.
  const endedAtToolResult = Boolean(reply.terminatedReply) && !host.pausePending && !signal.aborted;
  if (error && !budgetExceeded && !endedAtToolResult && (!host.pausePending || signal.aborted)) {
    let message = sanitizeProviderError(activeStreamTarget.model.provider, error);
    if (
      !signal.aborted &&
      terminalMessage?.role === "assistant" &&
      terminalMessage.stopReason !== "aborted" &&
      fallbackState.primaryFailure &&
      fallbackState.nextIndex >= (request.fallbackModels?.length ?? 0) &&
      fallbackState.backupOutcomes.size > 0 &&
      (request.fallbackModels ?? []).every(
        (choice) =>
          sameModelTarget(choice, request.model) ||
          fallbackState.backupOutcomes.has(modelTargetKey(choice)),
      )
    ) {
      message = modelFallbackFailure(fallbackState.primaryFailure, [
        ...fallbackState.backupOutcomes.values(),
      ]);
    }
    const failure = modelFailure(error, message, {
      provider: activeStreamTarget.config.provider,
      primaryProvider: fallbackState.request.model.provider,
      failedAfterAccepting:
        terminalMessage?.role === "assistant" &&
        deps.providerFailures.get(terminalMessage.content) === true,
    });
    // Only a rejection nothing explains needs its request's shape to be reproduced.
    throw failure.constructor === Error
      ? attachRejectedRequests(failure, deps.rejectedRequests)
      : failure;
  }
  // Only an assistant message can hold the answer a provider left off the deltas;
  // a trailing tool result is tool output, not the model's reply.
  if (
    !budgetExceeded &&
    terminalMessage?.role === "assistant" &&
    !messageHasToolCall(terminalMessage)
  ) {
    const completedText = assistantText(terminalMessage);
    const terminalText =
      reply.joinDropped && completedText.startsWith(reply.joinDropped)
        ? completedText.slice(reply.joinDropped.length)
        : completedText;
    const sincePendingFinal = reply.streamed.slice(reply.streamedBeforePendingFinal);
    if (terminalText.trim() && !sincePendingFinal.includes(terminalText)) {
      const missing =
        sincePendingFinal && terminalText.startsWith(sincePendingFinal)
          ? terminalText.slice(sincePendingFinal.length)
          : terminalText;
      if (missing) {
        queue.push({ type: "text", text: missing });
        reply.streamed += missing;
        reply.toolWorkPendingFinal = false;
      }
    }
  }
  if (budgetExceeded) {
    const budgetMessage = exhausted
      ? runBudgetExceededMessage(exhausted.reason, exhausted.limit)
      : runBudgetExceededMessage("TOOL_BUDGET_EXCEEDED", host.toolCallBudget.limit);
    if (reply.streamed.trim()) {
      const suffix = `\n\n${budgetMessage}`;
      queue.push({ type: "text", text: suffix });
      reply.streamed += suffix;
    } else {
      queue.push({ type: "text", text: budgetMessage });
      reply.streamed = budgetMessage;
    }
  } else if (reply.terminatedReply && !host.pausePending) {
    // The turn ended at a terminating tool result; its reply is the final answer.
    if (reply.streamed.trim()) {
      const suffix = `\n\n${reply.terminatedReply}`;
      queue.push({ type: "text", text: suffix });
      reply.streamed += suffix;
    } else {
      queue.push({ type: "text", text: reply.terminatedReply });
      reply.streamed = reply.terminatedReply;
    }
  } else if (!host.pausePending && reply.toolWorkPendingFinal) {
    if (request.allowSilentEmpty) {
      // Scheduled/FYI runs may finish after tools with no user-visible text.
      reply.streamed = "";
    } else {
      throw new ModelOutputError(MISSING_TOOL_FINAL_RESPONSE_ERROR);
    }
  } else if (!reply.streamed.trim() && !host.pausePending) {
    reply.streamed = "";
    const lastMessage = agent.state.messages.at(-1);
    const fallback = lastMessage?.role === "assistant" ? assistantText(lastMessage) : "";
    if (fallback.trim()) {
      queue.push({ type: "text", text: fallback });
      reply.streamed = fallback;
    } else if (reply.toolWorkPendingFinal && !request.allowSilentEmpty) {
      throw new ModelOutputError(MISSING_TOOL_FINAL_RESPONSE_ERROR);
    } else if (deps.wouldEndEmpty()) {
      reply.streamed = request.emptyResponseText?.trim() || "No response. Try again.";
      queue.push({ type: "text", text: reply.streamed });
    }
  }
  queue.push(reply.streamed.trim() ? { type: "done", text: reply.streamed } : { type: "done" });
}
