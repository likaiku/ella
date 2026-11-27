import { Agent } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Context, Message, Model } from "@earendil-works/pi-ai";
import type {
  AdapterContext,
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
  AgentSteeringMessage,
  AgentUsage,
  ModelCallObserver,
} from "@ella/adapter-kit";
import { ModelAccountError, ModelOutputError, TransientModelError } from "@ella/adapter-kit";
import { MODEL_IMAGE_INPUT_ERROR } from "@ella/core";
import { getLogger } from "@ella/logging";
import { deliverFinishedShells } from "../../computers/sandbox/shell-command-stream.js";
import { withAutomatedLabels } from "../../messaging/automated-messages.js";
import { withCloudflareAuth } from "../../models/endpoints/cloudflare-ai-gateway.js";
import {
  midTaskMessageFromPrompt,
  midTaskMessagePrompt,
} from "../../runs/assembly/run-replies.prompt.js";
import { runToolCallIds, uniqueToolCallIdStream } from "../../runs/turn/tool-call-ids.js";
import type { ComputerModeCheckpoint } from "../../runs/turn/turn-checkpoint.js";
import {
  restoreTurnCheckpoint,
  serializeTurnCheckpoint,
  withoutSavedMeetingResult,
} from "../../runs/turn/turn-checkpoint.js";
import { neutralizeSpeakerLabels } from "../context/history-speakers.js";
import type { RuntimeContextDecision } from "../context/runtime-context.js";
import { createRuntimeContextPolicy } from "../context/runtime-context.js";
import type { RejectedProviderRequest } from "../provider-request-shape.js";
import { attachRejectedRequests, rejectedRequestsOf } from "../provider-request-shape.js";
import { fallbackSystemPrompt } from "../runtime.prompt.js";
import { withoutThinkingFrom } from "../thinking-signatures.js";
import { estimatePiImageTokens } from "./pi-image-context.js";
import {
  buildTurnCheckpoint,
  checkpointWithFinishedSiblings,
  replayCheckpoint,
} from "./pi-runtime-checkpoint.js";
import { sanitizeError } from "./pi-runtime-errors.js";
import type { FallbackStreamState } from "./pi-runtime-fallback.js";
import { fallbackAwareModelStream } from "./pi-runtime-fallback.js";
import {
  speakerText,
  toHistory,
  toPiImages,
  withLeadingUser,
  withoutSteeringMessages,
} from "./pi-runtime-history.js";
import type { RuntimeModelTarget } from "./pi-runtime-models.js";
import {
  cardOutputCeiling,
  modelForCompletion,
  resizeRuntimeTarget,
  resolveRuntimeModel,
  sameModelTarget,
  thinkingLevelFor,
} from "./pi-runtime-models.js";
import {
  abortableRunEvents,
  activeRun,
  registerActiveRun,
  unregisterActiveRun,
} from "./pi-runtime-run-lifecycle.js";
import { createTurnEvents, initialTurnReplyState } from "./pi-runtime-turn-events.js";
import { finishTurnOutcome } from "./pi-runtime-turn-outcome.js";
import type { PiSessionHandle, PiSessionRecorder } from "./pi-session.js";
import { PiJsonlSessionRecorder } from "./pi-session.js";
import { conversationSessionId, reliableModelStream } from "./stream/pi-runtime-stream.js";
import { withPiThinkingActivity } from "./stream/pi-thinking-activity.js";
import {
  admitModelCall,
  recordModelUsage,
  runBudgetExceededMessage,
  runBudgetExceededProgress,
  runBudgetLimits,
} from "./tools/pi-run-budget.js";
import {
  COMPUTER_MODE_TOOLS,
  computerSelection,
  computerTarget,
  computerTransitionTool,
  restoreComputerModels,
} from "./tools/pi-runtime-computer-mode.js";
import type { ToolCallBudget, ToolHost } from "./tools/pi-runtime-tools.js";
import {
  agentToolDefinitions,
  createQueue,
  releaseToolCallBudget,
  toAgentTools,
  toolCallBudgetFor,
} from "./tools/pi-runtime-tools.js";
import { withPiTelemetry } from "./usage/pi-telemetry.js";
import { observedPiStream } from "./usage/pi-usage.js";

const MAX_REJECTED_REQUESTS = 5;

// Shown as a failed-run error, not an assistant message. Asking the user to
// continue stores that sentence as the reply, and the next "continue" runs
// tools and misses a final answer again.
export { MISSING_TOOL_FINAL_RESPONSE_ERROR } from "@ella/core";

export interface PiAgentRuntimeOptions {
  /** Directory where Pi JSONL sessions are written. Omit to disable recording. */
  sessionRoot?: string;
  /** Explicit transport for tests and synthetic wire diagnostics. */
  modelFetch?: typeof globalThis.fetch;
  modelCallObserver?: ModelCallObserver;
  /** Sanitized per-call selection telemetry; never includes prompt or credentials. */
  onContextDecision?: (
    decision: RuntimeContextDecision & {
      runId: string;
      agentId?: string;
      usage: AgentUsage;
    },
  ) => void;
}

export class PiAgentRuntime implements AgentRuntime {
  private readonly sessionRecorder?: PiSessionRecorder;
  private readonly modelFetch?: typeof globalThis.fetch;
  private readonly modelCallObserver?: ModelCallObserver;
  private readonly onContextDecision?: PiAgentRuntimeOptions["onContextDecision"];

  constructor(options: PiAgentRuntimeOptions = {}) {
    // A mistyped cap fails when the worker or API starts, not on the first model call.
    runBudgetLimits();
    this.modelFetch = options.modelFetch;
    this.modelCallObserver = options.modelCallObserver;
    this.onContextDecision = options.onContextDecision;
    this.sessionRecorder = options.sessionRoot
      ? new PiJsonlSessionRecorder(options.sessionRoot)
      : undefined;
  }

  describe() {
    return {
      id: "pi",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: {
        streaming: true,
        compaction: true,
        tools: true,
        scripted: false,
      },
    };
  }

  async abort(runId: string): Promise<void> {
    const active = activeRun(runId);
    active?.controller.abort();
    await active?.work;
  }

  run(
    request: AgentRunRequest,
    context?: Partial<AdapterContext>,
  ): AsyncIterableIterator<AgentRuntimeEvent> {
    const controller = new AbortController();
    return abortableRunEvents(controller, this.runEvents(request, controller, context));
  }

  private async *runEvents(
    request: AgentRunRequest,
    controller: AbortController,
    context?: Partial<AdapterContext>,
  ): AsyncGenerator<AgentRuntimeEvent, void> {
    const signal = context?.signal
      ? AbortSignal.any([controller.signal, context.signal])
      : controller.signal;
    const queue = createQueue();
    let thinking = false;
    const setThinking = (active: boolean) => {
      const next = active && !signal.aborted;
      if (thinking === next) return;
      thinking = next;
      queue.push({ type: "thinking", active: next });
    };
    const stopThinking = () => setThinking(false);
    signal.addEventListener("abort", stopThinking, { once: true });

    const work = withPiTelemetry(request, async (span) => {
      let trackedBudget: ToolCallBudget | undefined;
      let yielded = false;
      let handBackFailed = false;
      // Ends the turn only once the run's executor has saved it and handed the run back.
      const handBack = (checkpoint: string) =>
        new Promise<boolean>((resolve) => {
          if (signal.aborted) return resolve(false);
          const stop = () => resolve(false);
          signal.addEventListener("abort", stop, { once: true });
          queue.push({
            type: "yielded",
            checkpoint,
            answer: (handedBack) => {
              signal.removeEventListener("abort", stop);
              resolve(handedBack);
            },
          });
        });
      let resumeHost: ToolHost | undefined;
      try {
        const saved = request.turnCheckpoint
          ? restoreTurnCheckpoint(request.turnCheckpoint, request.model)
          : undefined;
        const savedMode = saved?.computerMode;
        // An executor that resolved the pinned models already passes them in.
        if (savedMode && !request.computerModel) {
          const pinned = await restoreComputerModels(request, savedMode);
          request = { ...request, model: pinned.main, computerModel: pinned.computer };
        }
        const selectedModel = resolveRuntimeModel(request.model);
        if (!selectedModel.model) {
          queue.push({
            type: "text",
            text: `Unknown model ${selectedModel.provider}/${selectedModel.modelId}`,
          });
          queue.push({ type: "done" });
          return;
        }
        const { models, model, apiKey } = selectedModel;
        const toolDefs = request.tools;
        const completionModel = modelForCompletion(model, request.model.maxTokens);
        trackedBudget = toolCallBudgetFor(request.runId, {
          toolCalls: saved?.toolCallCount,
          modelCalls: saved?.modelCallCount,
          inputTokens: saved?.inputTokens,
          outputTokens: saved?.outputTokens,
          elapsedMs: saved?.runBudgetElapsedMs,
          sandboxCommands: saved?.sandboxCommandCount,
          sandboxMs: saved?.sandboxMs,
        });
        const initialModelTarget: RuntimeModelTarget = {
          config: request.model,
          models,
          model: completionModel,
          cardMaxTokens: cardOutputCeiling(model),
          apiKey,
          credentials: selectedModel.credentials,
        };
        const computer = request.computerModel ? computerTarget(request.computerModel) : undefined;
        let mode = savedMode?.mode ?? "main";
        // Where the current computer-mode span began; a resumed span is not known, so it is all.
        let computerFrom = 0;
        // The last finished span, whose reasoning is not the main model's, even on the same model id.
        let computerSpan: [number, number] | undefined;
        let mainTarget = initialModelTarget;
        let computerMode: ComputerModeCheckpoint | undefined = computer
          ? {
              version: 1,
              mode,
              main: computerSelection(request.model),
              computer: computerSelection(computer.config),
            }
          : undefined;
        const host: ToolHost = {
          queue,
          context,
          modelFetch: this.modelFetch,
          onContextDecision: this.onContextDecision,
          modelCallObserver: this.modelCallObserver,
          request,
          activeModel: mode === "computer" ? computer! : initialModelTarget,
          computerModeAllowed: computer ? () => mode === "computer" : undefined,
          models,
          model: completionModel,
          apiKey,
          toolCallBudget: trackedBudget,
          toolCallSeq: { value: 0 },
          providerToolCallIds: new Map(),
          abortTurn: () => undefined,
          signal,
          pausePending: false,
          pendingShells: [],
          modelResponses: 0,
        };
        resumeHost = host;
        const allTools = toAgentTools(toolDefs, host);
        const toolsByAgentName = agentToolDefinitions(toolDefs);
        // Replayed calls to tools the model no longer has say so in their results.
        const offeredToolNames = new Set(allTools.map((tool) => tool.name));
        // Tools the run can call but does not list are reached through use_tool, and replay so.
        const deferredToolNames = new Set(
          [...toolsByAgentName.keys()].filter((name) => !offeredToolNames.has(name)),
        );
        let tools = allTools;
        const seenSteeringIds: string[] = [];
        const initialSteering = request.claimSteering ? await request.claimSteering([]) : [];
        let hasCurrentImages = Boolean(
          request.currentRunRequiresImageInput ||
            (request.currentTurnImages?.length && !request.currentTurnImageFileFallback) ||
            initialSteering.some((item) => item.images?.length && !item.imageFileFallback),
        );
        seenSteeringIds.push(...initialSteering.map((item) => item.id));
        // A computer-mode checkpoint was written by the computer model; keep its thinking.
        const restored = request.turnCheckpoint
          ? restoreTurnCheckpoint(
              request.turnCheckpoint,
              mode === "computer" && computer ? computer.model : model,
            )
          : undefined;
        const history =
          restored?.messages ??
          toHistory(
            withoutSteeringMessages(request.history, initialSteering),
            request.prompt,
            request.sourceMessageId,
            offeredToolNames,
            deferredToolNames,
          );
        const representedHistoryIds = new Set(
          restored
            ? (restored.historyMessageIds ??
                history.flatMap((message) => {
                  const id = (message as Message & { ellaMessageId?: string }).ellaMessageId;
                  return id ? [id] : [];
                }))
            : [
                ...request.history.flatMap((message) => (message.id ? [message.id] : [])),
                ...(request.sourceMessageId ? [request.sourceMessageId] : []),
                ...initialSteering.map((item) => item.messageId),
              ],
        );
        // In a group the person's mid-run messages carry the same label as their history and
        // prompt; the raw text stays what ids and content are matched on.
        const steeringText = (item: AgentSteeringMessage) =>
          !request.promptSpeaker
            ? item.text
            : item.origin === "user"
              ? speakerText(request.promptSpeaker, item.text)
              : neutralizeSpeakerLabels(item.text);
        const promptWithSteering = (
          text: (item: AgentSteeringMessage) => string,
          prompt = request.prompt,
        ) =>
          initialSteering.length
            ? `${prompt}\n\nAdditional user context:\n${initialSteering.map(text).join("\n")}`
            : prompt;
        const initialPrompt = promptWithSteering((item) => item.text);
        const systemPrompt =
          restored?.systemPrompt ??
          (request.instructions ||
            fallbackSystemPrompt(toolDefs.some((tool) => tool.name === "computer_observe")));
        const thinkingLevel = thinkingLevelFor(model, request.model.thinkingLevel);
        let piSession: PiSessionHandle | undefined;
        // Never write an unscoped transcript. Production requests carry userId;
        // callers without an authenticated context simply skip optional recording.
        if (this.sessionRecorder && context?.userId) {
          try {
            piSession = await this.sessionRecorder.start({
              runId: request.runId,
              threadId: request.threadId,
              botId: request.botId,
              userId: context.userId,
              traceId: context?.traceId,
              // A resumed computer-mode turn starts on the computer model.
              provider: host.activeModel.model.provider,
              model: host.activeModel.model.id,
              thinkingLevel: thinkingLevelFor(
                host.activeModel.model,
                host.activeModel.config.thinkingLevel,
              ),
              systemPrompt,
              initialMessages: history.map(withoutSavedMeetingResult),
            });
          } catch (error) {
            getLogger().warn("Pi session recording could not start", {
              runId: request.runId,
              error,
            });
          }
        }

        let contextPolicy = createRuntimeContextPolicy(request, context, {
          credentialScope: apiKey,
          imageTokens: estimatePiImageTokens,
        });
        const contextPolicyFor = (target: RuntimeModelTarget) =>
          createRuntimeContextPolicy({ ...request, model: target.config }, context, {
            credentialScope: target.credentials?.accessToken ?? target.apiKey,
            imageTokens: estimatePiImageTokens,
          });
        let sentContext: { context: Context; sourceLength: number } | undefined;
        const prepareContext = (ctx: Context, m: Model<Api>) => {
          const prepared = contextPolicy.prepareContext(ctx, m);
          // The checkpoint keeps what the policy chose; the opening turn is added to each call.
          sentContext = { context: prepared, sourceLength: ctx.messages.length };
          return withLeadingUser(prepared);
        };
        const usageHooks = {
          prepareContext,
          imageTokens: estimatePiImageTokens,
          recordUsage: request.onUsage,
          onUsage: (usage: AgentUsage) => {
            contextPolicy.onUsage(usage);
            const budgetReason = recordModelUsage(host.toolCallBudget.run, usage);
            if (budgetReason) {
              queue.push({ type: "progress", text: runBudgetExceededProgress(budgetReason) });
              host.abortTurn();
            }
            const decision = contextPolicy.getDecision();
            if (decision)
              this.onContextDecision?.({
                ...decision,
                runId: request.runId,
                usage,
              });
          },
        };
        // The idle watchdog may clone a terminal message, preserving its content array. Each
        // failure records whether the provider had accepted that request before it failed.
        const providerFailures = new WeakMap<AssistantMessage["content"], boolean>();
        const rejectedRequests: RejectedProviderRequest[] = [];
        const hasBackups = Boolean(request.fallbackModels?.length);
        let agent: Agent;
        let activeStreamTarget = host.activeModel;
        // A tool result that ended the turn carries the reply the user must still see, and the
        // streamed reply is shared with the final outcome below.
        const reply = initialTurnReplyState();
        // Whether ending now would leave the user nothing: no text shown, no tools run, and the run
        // may not stay silent. Such a run answers with the empty-response text, so an empty model
        // reply is repeated first.
        const wouldEndEmpty = () =>
          !request.allowSilentEmpty && reply.toolCalls === 0 && !reply.streamed.trim();
        let fallbackState: FallbackStreamState = {
          request,
          getActive: () => activeStreamTarget,
          signal,
          isProviderFailure: (message) => providerFailures.has(message.content),
          attempted: new Set<string>(),
          nextIndex: 0,
          backupOutcomes: new Map(),
          selfRecoveries: 0,
          cutReplies: new WeakMap(),
          retriesEmptyReply: wouldEndEmpty,
          stream: (target, ctx, options) => {
            let accepted = false;
            if (hasCurrentImages && !target.model.input.includes("image")) {
              throw new Error(MODEL_IMAGE_INPUT_ERROR);
            }
            return withPiThinkingActivity(
              reliableModelStream(
                target.models,
                target.model,
                ctx,
                withCloudflareAuth(target.config, options),
                target.config.maxTokens,
                () => target.credentials?.accessToken ?? target.apiKey,
                (preparedOptions) =>
                  observedPiStream(
                    target.models,
                    target.model,
                    ctx,
                    preparedOptions,
                    (event) => queue.push(event),
                    target.config.callObserver ?? this.modelCallObserver,
                    {
                      operationKind: request.usageOperationKind ?? "answer",
                      userId: context?.userId,
                      runId: request.runId,
                      billing: target.config.billing,
                    },
                    {
                      ...usageHooks,
                      prepareContext,
                      onProviderError: (message) => providerFailures.set(message.content, accepted),
                      onRejectedRequest: (rejection, model) => {
                        accepted = !rejection;
                        if (rejection) {
                          if (rejectedRequests.push(rejection) > MAX_REJECTED_REQUESTS)
                            rejectedRequests.shift();
                          return;
                        }
                        // That model recovered; another model's rejection still explains a failure.
                        for (let index = rejectedRequests.length - 1; index >= 0; index -= 1) {
                          const entry = rejectedRequests[index];
                          if (entry?.provider === model.provider && entry.model === model.id)
                            rejectedRequests.splice(index, 1);
                        }
                      },
                    },
                  ),
                target.config.cacheCapabilities?.retentionMode,
              ),
              setThinking,
            );
          },
          onContextLimit: (contextWindow) => {
            const target = resizeRuntimeTarget(activeStreamTarget, contextWindow);
            activeStreamTarget = target;
            host.activeModel = target;
            host.model = target.model;
            agent.state.model = target.model;
            contextPolicy = contextPolicyFor(target);
          },
          // A throwaway policy, so judging a backup leaves the active policy's sent transcript
          // alone. Cache use is recorded only on usage, which a throwaway never sees. The opening
          // turn is added as on each call, so the backup is judged on what it would be sent.
          prepareForTarget: (target, ctx) => ({
            ...ctx,
            ...withLeadingUser(contextPolicyFor(target).prepareContext(ctx, target.model)),
          }),
          onSwitch: async (target) => {
            await request.onModelChange?.(target.config.provider, target.config.id);
            activeStreamTarget = target;
            contextPolicy = contextPolicyFor(target);
            host.activeModel = target;
            // A backup keeps its own effort.
            const nextThinkingLevel = thinkingLevelFor(
              target.model,
              target.config.thinkingLevel ??
                (sameModelTarget(target.config, request.model)
                  ? request.model.thinkingLevel
                  : undefined),
            );
            agent.state.model = target.model;
            agent.state.thinkingLevel = nextThinkingLevel;
            host.models = target.models;
            host.model = target.model;
            host.apiKey = target.credentials?.accessToken ?? target.apiKey;
          },
        };
        const mainFallbackState = fallbackState;
        const computerFallbackState: FallbackStreamState | undefined = computer
          ? {
              ...fallbackState,
              request: { ...request, model: computer.config, fallbackModels: [] },
              attempted: new Set(),
              backupOutcomes: new Map(),
            }
          : undefined;
        const setTarget = (target: RuntimeModelTarget) => {
          // Keep message origin metadata: Pi's per-provider serializers translate foreign
          // reasoning signatures and tool/result IDs together, including after resume.
          activeStreamTarget = target;
          host.activeModel = target;
          host.models = target.models;
          host.model = target.model;
          host.apiKey = target.credentials?.accessToken ?? target.apiKey;
          contextPolicy = contextPolicyFor(target);
          if (agent) {
            agent.state.model = target.model;
            agent.state.thinkingLevel = thinkingLevelFor(target.model, target.config.thinkingLevel);
          }
        };
        const modeTools = () => {
          if (!computer) return allTools;
          const transition = computerTransitionTool(
            mode,
            async () => {
              const next = mode === "main" ? computer : mainTarget;
              await request.onModelChange?.(
                next.config.provider,
                next.config.id,
                next === computer,
              );
              signal.throwIfAborted();
              if (mode === "main") {
                mainTarget = {
                  ...activeStreamTarget,
                  config: {
                    ...activeStreamTarget.config,
                    thinkingLevel: agent.state.thinkingLevel,
                  },
                };
                mode = "computer";
                computerFrom = agent.state.messages.length;
                fallbackState = computerFallbackState!;
                setTarget(computer);
              } else {
                mode = "main";
                computerSpan = [computerFrom, agent.state.messages.length];
                fallbackState = mainFallbackState;
                setTarget(mainTarget);
              }
              computerMode = {
                version: 1,
                mode,
                main: computerSelection(mainTarget.config),
                computer: computerSelection(computer.config),
              };
              if (mode === "computer")
                fallbackState.messagesBeforeSwitch = agent.state.messages.length;
              tools = modeTools();
              agent.state.tools = tools;
            },
            signal,
          );
          if (
            allTools.some((tool) =>
              ["enter_computer_mode", "leave_computer_mode"].includes(tool.name),
            )
          )
            throw new Error("Computer mode tool name collision");
          return [
            ...allTools.filter(
              (tool) => mode === "computer" || !COMPUTER_MODE_TOOLS.has(tool.label),
            ),
            transition,
          ];
        };
        tools = modeTools();
        if (computer) {
          fallbackState = mode === "computer" ? computerFallbackState! : mainFallbackState;
          setTarget(activeStreamTarget);
          if (savedMode)
            await request.onModelChange?.(
              activeStreamTarget.config.provider,
              activeStreamTarget.config.id,
              mode === "computer",
            );
        }
        const toolCallIds = runToolCallIds(history as Message[], host.providerToolCallIds);
        agent = new Agent({
          sessionId: conversationSessionId(request.threadId, request.botId),
          steeringMode: "all",
          streamFn: (_m, ctx, options) => {
            const budgetReason = admitModelCall(host.toolCallBudget.run);
            if (budgetReason) {
              queue.push({ type: "progress", text: runBudgetExceededProgress(budgetReason) });
              host.abortTurn();
              const limit = host.toolCallBudget.run.exhausted?.limit ?? 0;
              throw new Error(runBudgetExceededMessage(budgetReason, limit));
            }
            return uniqueToolCallIdStream(
              fallbackAwareModelStream(
                fallbackState,
                ctx,
                withAutomatedLabels({ ...options, fetch: this.modelFetch ?? options?.fetch }),
              ),
              toolCallIds,
            );
          },
          getApiKey:
            hasBackups || computer
              ? async () => activeStreamTarget.credentials?.accessToken ?? activeStreamTarget.apiKey
              : async () => apiKey,
          finishTurn: async (turn, turnSignal) => {
            let finishedShells: string | undefined;
            await deliverFinishedShells(
              (text) => {
                finishedShells = text;
              },
              host.pendingShells,
              turn,
              turnSignal,
            );
            // Between steps a stopping process hands the turn back, so the next process resumes
            // here instead of repeating a step cut off at the drain limit. A running shell's
            // output would only reach this process, so the turn keeps going until it is read.
            // The hand-back is only a shortcut: when it fails, the turn goes on here as before.
            if (
              (request.yieldSignal?.aborted || request.pauseSignal?.aborted) &&
              !handBackFailed &&
              (turn.toolResults.length > 0 || request.pauseSignal?.aborted) &&
              !turnSignal?.aborted &&
              !host.pausePending &&
              !reply.terminatedReply &&
              !turnEvents.hasPendingJoin() &&
              host.pendingShells.length === 0
            ) {
              const checkpoint = turnCheckpointAt("");
              if (finishedShells)
                checkpoint.messages.push({
                  role: "user",
                  content: finishedShells,
                  timestamp: Date.now(),
                });
              if (await handBack(serializeTurnCheckpoint(checkpoint))) {
                yielded = true;
                return { action: "end" };
              }
              handBackFailed = true;
            }
            // Steered, so the output reaches the next model request like a tool result. A
            // follow-up waits until the model stops and then costs one model turn each.
            if (finishedShells)
              agent.steer({ role: "user", content: finishedShells, timestamp: Date.now() });
          },
          prepareNextTurnWithContext: async (turn) => {
            const update = computer
              ? {
                  context: {
                    ...turn.context,
                    tools,
                    messages:
                      mode === "main" && computerSpan
                        ? withoutThinkingFrom(turn.context.messages, ...computerSpan)
                        : turn.context.messages,
                  },
                  model: activeStreamTarget.model,
                  thinkingLevel: thinkingLevelFor(
                    activeStreamTarget.model,
                    activeStreamTarget.config.thinkingLevel,
                  ),
                }
              : undefined;
            if (!request.claimSteering) return update;
            // The turn is ending at a terminating result that aborted the agent; no
            // model request would answer a follow-up claimed now, and a completed run
            // deletes its claimed steering. Leave the message queued for the next run.
            if (reply.terminatedReply && !host.pausePending) return update;
            const steering = await request.claimSteering([...seenSteeringIds]);
            if (steering.length === 0) return update;
            seenSteeringIds.push(...steering.map((item) => item.id));
            for (const item of steering) representedHistoryIds.add(item.messageId);
            if (steering.some((item) => item.images?.length && !item.imageFileFallback))
              hasCurrentImages = true;
            const messages = steering.map((item): Message => {
              const images = toPiImages(item.images);
              const text =
                item.origin === "user"
                  ? midTaskMessagePrompt(
                      steeringText(item),
                      toolDefs.some((tool) => tool.name === "message_user"),
                    )
                  : midTaskMessageFromPrompt(steeringText(item), item.origin);
              return {
                role: "user",
                content: images.length ? [{ type: "text", text }, ...images] : text,
                timestamp: Date.now(),
              };
            });
            // Ordered with the turn's other events, so the run can treat it as a turn boundary.
            queue.push({
              type: "steered",
              fromRunUser: steering.some((item) => item.origin === "user"),
            });
            // Returned rather than steered: Pi polls its steering queue once per turn before
            // this hook runs, and skips the poll after it when that one found a message, such
            // as a finished shell's output. Returned messages always go into the next request.
            return { ...update, messages };
          },
          initialState: {
            systemPrompt,
            model: activeStreamTarget.model,
            thinkingLevel: computer
              ? thinkingLevelFor(activeStreamTarget.model, activeStreamTarget.config.thinkingLevel)
              : thinkingLevel,
            tools,
            messages: history,
          },
        });

        let restoringCalls = false;
        // Pi publishes parallel results into state only after the entire batch.
        // Retain completed siblings separately so a pause can include them now.
        const finishedCalls = new Map<string, Message>();
        const turnCheckpointAt = (pendingToolCallId: string) => {
          const messages = sentContext
            ? [
                ...sentContext.context.messages,
                ...agent.state.messages.slice(sentContext.sourceLength),
              ]
            : [...agent.state.messages];
          return buildTurnCheckpoint({
            messages: messages as Message[],
            tools,
            restoringCalls,
            pendingToolCallId,
            budget: host.toolCallBudget,
            ...(computerMode
              ? {
                  computerMode: {
                    ...computerMode,
                    main: computerSelection(
                      mode === "main" ? activeStreamTarget.config : mainTarget.config,
                    ),
                  },
                }
              : {}),
            provider: activeStreamTarget.model.provider,
            model: activeStreamTarget.model.id,
            systemPrompt,
            historyMessageIds: [...representedHistoryIds],
          });
        };
        host.captureCheckpoint = async (toolCallId, executionId) => {
          if (!request.onCheckpoint) return;
          const checkpoint = turnCheckpointAt(toolCallId);
          await request.onCheckpoint(
            () =>
              serializeTurnCheckpoint(
                checkpointWithFinishedSiblings(checkpoint, toolCallId, finishedCalls),
              ),
            executionId,
          );
        };

        const onAbort = () => {
          agent.abort();
        };
        host.abortTurn = onAbort;
        if (signal.aborted) {
          queue.push({ type: "done", text: "stopped" });
          return;
        }
        signal.addEventListener("abort", onAbort);

        const turnEvents = createTurnEvents({
          queue,
          request,
          host,
          agent,
          getFallbackState: () => fallbackState,
          toolsByAgentName,
          finishedCalls,
          stopThinking,
          appendMessage: (message) => piSession?.appendMessage(withoutSavedMeetingResult(message)),
          state: reply,
        });
        turnEvents.subscribe();

        // No "working…" progress push here: the shell already renders its own
        // placeholder while a run is active, and emitting one here shows two.
        const images = toPiImages([
          ...(request.currentTurnImages ?? []),
          ...initialSteering.flatMap((item) => item.images ?? []),
        ]);
        try {
          if (restored) {
            await replayCheckpoint({
              agent,
              history: history as Message[],
              restored,
              tools,
              request,
              host,
              signal,
              initialPrompt,
              initialSteering,
              representedHistoryIds,
              offeredToolNames,
              deferredToolNames,
              toolCallIds,
              steeringText,
              reply,
              appendMessage: (message) =>
                piSession?.appendMessage(withoutSavedMeetingResult(message)),
              setRestoringCalls: (value) => {
                restoringCalls = value;
              },
            });
          } else {
            // Only the person's messages go under their label; anyone else's is framed by origin.
            await agent.prompt(
              promptWithSteering(
                (item) =>
                  item.origin === "user"
                    ? steeringText(item)
                    : midTaskMessageFromPrompt(steeringText(item), item.origin),
                request.promptSpeaker
                  ? speakerText(request.promptSpeaker, request.prompt)
                  : request.prompt,
              ),
              images?.length ? images : undefined,
            );
          }
        } finally {
          try {
            await agent.waitForIdle();
          } finally {
            signal.removeEventListener("abort", onAbort);
          }
        }
        // A continuation that failed or stopped early still hands over what it wrote.
        turnEvents.releaseJoin();
        if (yielded) return;

        finishTurnOutcome({
          queue,
          request,
          host,
          agent,
          signal,
          fallbackState,
          activeStreamTarget,
          providerFailures,
          rejectedRequests,
          reply,
          wouldEndEmpty,
        });
      } catch (error) {
        span?.setStatus({ status: "error" });
        const message = sanitizeError(error instanceof Error ? error.message : String(error));
        queue.fail(
          error instanceof TransientModelError
            ? new TransientModelError(message)
            : error instanceof ModelAccountError
              ? new ModelAccountError(message)
              : error instanceof ModelOutputError
                ? new ModelOutputError(message)
                : attachRejectedRequests(new Error(message), rejectedRequestsOf(error) ?? []),
        );
      } finally {
        stopThinking();
        signal.removeEventListener("abort", stopThinking);
        queue.close();
        if (trackedBudget) {
          const keepForResume =
            (signal.aborted || Boolean(resumeHost?.pausePending) || yielded) &&
            !trackedBudget.exceeded &&
            !trackedBudget.run.exhausted;
          releaseToolCallBudget(request.runId, keepForResume);
        }
      }
    });
    const active = { controller, work };
    registerActiveRun(request.runId, active);

    try {
      yield* queue.iterate();
    } finally {
      controller.abort();
      await work;
      unregisterActiveRun(request.runId, active);
    }
  }
}
