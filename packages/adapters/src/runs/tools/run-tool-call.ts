import type {
  AgentToolExecutionObserver,
  ConnectorCall,
  ToolApprovalRequestBinding,
} from "@ella/adapter-kit";
import { APPROVED_ACTION_NOT_RUN_ERROR } from "@ella/core";
import type { AuditEventInput, Prisma } from "@ella/db";
import {
  APPROVAL_EXPIRED_RESULT,
  appendEventInTransaction,
  recordAuditEvent,
  recordAuditEventInTransaction,
} from "@ella/db";
import { bestEffort, getLogger } from "@ella/logging";
import {
  isTerminatingReplyResult,
  resolveDuplicateEffectGate,
  settleUncertainEffect,
  uncertainEffectResult,
  validateApprovedEffectBinding,
} from "../../approvals/approval-effect.js";
import { sanitizeConnectorError } from "../../integrations/connector-safety.js";
import type { PurchaseApproval } from "../../payments/purchase-gate.js";
import type { RunContext } from "../assembly/run-context.js";
import type { recordEffect } from "../lifecycle/run-effects.js";
import {
  claimEffect,
  completeEffect,
  settleEffect,
  uncertainEffectError,
} from "../lifecycle/run-effects.js";
import {
  markToolCompletionWritten,
  toolCompletionEventInput,
  toolCompletionFromResult,
} from "../turn/tool-completion-audit.js";
import { refusal } from "../turn/tool-refusal.js";
import type { ToolAuditContext, ToolExecutionAuditAction } from "./run-tool-audit.js";
import {
  AuditUnavailableError,
  isAuditUnavailable,
  toolAuditEventInput,
} from "./run-tool-audit.js";
import { callMediaTool } from "./run-tools-files.js";
import { callPaidService } from "./run-tools-integrations.js";
import type { ToolAuthorizationDecision } from "./tool-authorization.js";

export type AppliedEffect = Awaited<ReturnType<typeof recordEffect>>;

export class ToolAuthorizationClaimError extends Error {
  constructor(readonly decision: ToolAuthorizationDecision) {
    super("Tool authorization was revoked before execution");
  }
}

/** A tool call that passed its approval gate, as tool handlers receive it. */
export interface ToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly executionId: string;
  readonly observer: AgentToolExecutionObserver | undefined;
  readonly connectorCall: ConnectorCall;
  /** Idempotency key of this call's effect; also the delivery key of what it sends. */
  readonly effectKey: string;
  /** The effect recorded for this call. Read-only tools that need no approval have none. */
  readonly applied: AppliedEffect | undefined;
  readonly approvalBinding: ToolApprovalRequestBinding | undefined;
  /** Identity of the policy decision behind this call, for its decision and completion rows. */
  readonly audit?: ToolAuditContext;
  readonly nextApprovedTool: string | undefined;
  /** A gated call that policy or the reviewer allowed without asking. */
  readonly bypassApproval: boolean;
  /**
   * The approved payment this call presses, counted against the user's spending limit just before
   * the press: the handler records it then, so a call that stops earlier never uses the room.
   */
  readonly spend: PurchaseApproval | undefined;
  /** Rechecks live authorization with the same transaction that claims execution. */
  readonly beforeClaim?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** This call moved its effect to executing. request_secret can hand the claim back. */
  claimedEffect: boolean;
  /** Store the result on the effect; false when it could not be stored. */
  readonly persistEffectResult: (result: unknown) => Promise<boolean>;
  /** Store the result and return it, or an uncertain-effect result when storing failed. */
  readonly finish: (result: unknown, outcome?: "uncertain") => Promise<unknown>;
  /** Record a thrown handler without claiming that its external effect succeeded. */
  readonly fail: (error: unknown) => Promise<boolean>;
  /** Claim the effect to execute it, or return what an earlier attempt already settled. */
  readonly claimOrReturn: (from: "approved" | "intended") => Promise<unknown | undefined>;
}

function terminalMeasurements(result: unknown): AuditEventInput["metadata"] {
  const value =
    result &&
    typeof result === "object" &&
    (result as { kind?: unknown }).kind === "agent_tool_result" &&
    "details" in result
      ? (result as { details: unknown }).details
      : result;
  const cost =
    value && typeof value === "object" && "cost_usd" in value
      ? (value as { cost_usd: unknown }).cost_usd
      : undefined;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {};
}

/**
 * The writer of one call's lifecycle stages. Every stage commits in the transaction that moves
 * the call's effect, so a stage that cannot be recorded rolls that move back with it.
 */
export function toolStageWriter(
  ctx: RunContext,
  name: string,
  details: ToolAuditContext | undefined,
  effectKey: string,
  effectId?: string,
): (
  tx: Prisma.TransactionClient,
  action: ToolExecutionAuditAction,
  outcome?: AuditEventInput["outcome"],
  extra?: AuditEventInput["metadata"],
) => Promise<void> {
  return async (tx, action, outcome = "success", extra = {}) => {
    try {
      await recordAuditEventInTransaction(
        tx,
        toolAuditEventInput(
          ctx,
          action,
          name,
          outcome,
          {
            ...details,
            effectKey,
            effectId,
          },
          extra,
        ),
      );
    } catch (error) {
      throw new AuditUnavailableError(`${name}: ${action} could not be recorded`, { cause: error });
    }
  };
}

export function createToolCall(
  ctx: RunContext,
  fields: Omit<
    ToolCall,
    "claimedEffect" | "persistEffectResult" | "finish" | "fail" | "claimOrReturn"
  >,
): ToolCall {
  const { deps } = ctx;
  const { name, args, applied, approvalBinding } = fields;
  const writeStage = toolStageWriter(ctx, name, fields.audit, fields.effectKey, applied?.effect.id);
  const completionTarget = {
    spaceId: ctx.run.spaceId,
    threadId: ctx.thread.id,
    botId: ctx.bot.id,
    runId: ctx.runId,
  };
  const completionEvents = deps.events ?? deps;
  let startedAt: number | undefined;
  let terminalWritten = false;
  const persistTerminal = async (
    result: unknown,
    status: "completed" | "uncertain",
    completionResult: unknown = result,
  ): Promise<boolean> => {
    if (terminalWritten) return false;
    // A handler's error result settles the effect too, but as a failure.
    const failed =
      status === "uncertain" ||
      (typeof result === "object" && result !== null && "error" in result) ||
      isTerminatingReplyResult(result);
    const durationMs = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt);
    const completion = toolCompletionFromResult(
      { name, executionId: fields.executionId, durationMs },
      completionResult,
    );
    let completionSeq: number | undefined;
    const settle = async (tx: Prisma.TransactionClient) => {
      await writeStage(
        tx,
        failed ? "tool.failed" : "tool.completed",
        failed ? "failure" : "success",
        { ...terminalMeasurements(result), durationMs },
      );
      const event = await appendEventInTransaction(
        tx,
        toolCompletionEventInput(completionTarget, completion, deps.secrets),
      );
      completionSeq = event.seq;
    };
    try {
      const written = applied
        ? await settleEffect(
            deps,
            applied.effect.id,
            call.claimedEffect ? "executing" : "intended",
            result,
            status,
            settle,
          )
        : await deps.prisma.$transaction(settle).then(() => true);
      terminalWritten = true;
      if (written && completionSeq !== undefined && completionEvents.notify)
        await bestEffort(
          "tool completion notify",
          completionEvents.notify(ctx.thread.id, completionSeq),
        );
      markToolCompletionWritten(completionEvents, completionTarget, fields.executionId, written);
      return written;
    } catch (error) {
      markToolCompletionWritten(completionEvents, completionTarget, fields.executionId, false);
      // The side effect may already have happened. Try a separate atomic uncertainty transition
      // rather than leaving an executing row that a later call cannot safely replay.
      if (status === "completed" && applied && call.claimedEffect) {
        return persistTerminal(uncertainEffectResult(name, args), "uncertain").then(() => false);
      }
      throw error;
    }
  };
  const call: ToolCall = {
    ...fields,
    claimedEffect: false,
    persistEffectResult: (result) => persistTerminal(result, "completed"),
    fail: async (error) => {
      const failure = { error: sanitizeConnectorError(error, deps.secrets) };
      return call.claimedEffect
        ? persistTerminal(uncertainEffectResult(name, args), "uncertain", failure)
        : persistTerminal(failure, "completed");
    },
    finish: async (result, outcome) => {
      try {
        const written =
          outcome === "uncertain" && call.claimedEffect
            ? await persistTerminal(result, "uncertain")
            : await call.persistEffectResult(result);
        return written ? result : uncertainEffectResult(name, args);
      } catch (error) {
        getLogger().warn("tool terminal persistence unavailable", {
          tool: name,
          executionId: fields.executionId,
          "error.detail": sanitizeConnectorError(error, deps.secrets),
        });
        return uncertainEffectResult(name, args);
      }
    },
    claimOrReturn: async (from) => {
      if (!applied) {
        if (startedAt !== undefined) return undefined;
        try {
          await deps.prisma.$transaction(async (tx) => {
            await fields.beforeClaim?.(tx);
            await writeStage(tx, "tool.started");
          });
        } catch (error) {
          if (isAuditUnavailable(error))
            return refusal(
              "audit_unavailable",
              `${name} was not run because its audit record could not be stored. Don't retry; tell the user.`,
            );
          throw error;
        }
        startedAt = Date.now();
        return undefined;
      }
      let claimed = false;
      try {
        claimed = await claimEffect(
          deps,
          ctx.runId,
          applied!.effect.id,
          from,
          approvalBinding,
          async (tx) => {
            await fields.beforeClaim?.(tx);
            await writeStage(tx, "tool.started");
          },
        );
      } catch (error) {
        if (error instanceof ToolAuthorizationClaimError) {
          const decision = error.decision;
          await recordAuditEvent(
            toolAuditEventInput(ctx, "tool.denied", name, "denied", {
              ...fields.audit,
              reason: decision.reasonCode,
              effectId: applied?.effect.id,
              decision: "deny",
              authorizationPolicyVersion: decision.authorizationPolicyVersion,
              authorizationSnapshotVersion: decision.authorizationSnapshotVersion,
              authorizationSnapshotPolicyVersion: decision.authorizationSnapshotPolicyVersion,
              authorizationRoleIds: decision.roleIds.join(","),
              authorizationDepartmentIds: decision.departmentIds.join(","),
              authorizationReasonCode: decision.reasonCode,
              authorizationSource: decision.authorizationSource,
              parentBotId: decision.parentBotId,
            }),
          );
          return refusal(
            "authorization_denied",
            `${name} is not permitted by the current workspace authorization (${decision.reasonCode}). Don't retry; tell the user.`,
          );
        }
        if (isAuditUnavailable(error))
          return refusal(
            "audit_unavailable",
            `${name} was not run because its audit record could not be stored. Don't retry; tell the user.`,
          );
        throw error;
      }
      if (claimed) {
        call.claimedEffect = true;
        startedAt = Date.now();
        return undefined;
      }
      const current = await deps.prisma.externalEffect.findUnique({
        where: { id: applied!.effect.id },
      });
      if (current) {
        if (from === "approved" && current.status === "approved") {
          const invalid = validateApprovedEffectBinding(current, approvalBinding!);
          if (invalid)
            return invalid === "expired"
              ? APPROVAL_EXPIRED_RESULT
              : {
                  error: `${APPROVED_ACTION_NOT_RUN_ERROR} Approval ${invalid.replaceAll("_", " ")}.`,
                };
        }
        const retryGate = resolveDuplicateEffectGate(current, name);
        if (retryGate.action === "return") return retryGate.result;
        if (retryGate.action === "uncertain") {
          return settleToolUncertainty(ctx, call, applied!.effect.id, name);
        }
      }
      throw uncertainEffectError(name);
    },
  };
  return call;
}

export async function settleToolUncertainty(
  ctx: RunContext,
  call: ToolCall,
  effectId: string,
  toolName: string,
) {
  if (call.name === "generate_image" || call.name === "generate_video") {
    const recovered = await callMediaTool(ctx, call, true);
    if (
      recovered !== undefined &&
      (await completeEffect(ctx.deps, effectId, "executing", recovered))
    )
      return recovered;
  }
  if (call.name === "service_call") {
    const recovered = await bestEffort("recover a paid service result", callPaidService(ctx, call));
    // Only an answer the provider settled carries a cost; anything else stays uncertain.
    if (
      recovered &&
      "cost_usd" in recovered &&
      (await completeEffect(ctx.deps, effectId, "executing", recovered))
    )
      return recovered;
  }
  return settleUncertainEffect(ctx.deps.prisma, effectId, toolName, call.args);
}
