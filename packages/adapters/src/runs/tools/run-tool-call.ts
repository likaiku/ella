import type {
  AgentToolExecutionObserver,
  ConnectorCall,
  ToolApprovalRequestBinding,
} from "@ella/adapter-kit";
import { APPROVED_ACTION_NOT_RUN_ERROR } from "@ella/core";
import type { AuditEventInput, Prisma } from "@ella/db";
import { APPROVAL_EXPIRED_RESULT, recordAuditEventInTransaction } from "@ella/db";
import { bestEffort } from "@ella/logging";
import {
  isTerminatingReplyResult,
  resolveDuplicateEffectGate,
  settleUncertainEffect,
  uncertainEffectResult,
  validateApprovedEffectBinding,
} from "../../approvals/approval-effect.js";
import type { PurchaseApproval } from "../../payments/purchase-gate.js";
import type { RunContext } from "../assembly/run-context.js";
import type { recordEffect } from "../lifecycle/run-effects.js";
import { claimEffect, completeEffect, uncertainEffectError } from "../lifecycle/run-effects.js";
import { refusal } from "../turn/tool-refusal.js";
import type { ToolAuditContext } from "./run-tool-audit.js";
import {
  AuditUnavailableError,
  isAuditUnavailable,
  toolAuditEventInput,
} from "./run-tool-audit.js";
import { callMediaTool } from "./run-tools-files.js";
import { callPaidService } from "./run-tools-integrations.js";

export type AppliedEffect = Awaited<ReturnType<typeof recordEffect>>;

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
  /** This call moved its effect to executing. request_secret can hand the claim back. */
  claimedEffect: boolean;
  /** Store the result on the effect; false when it could not be stored. */
  readonly persistEffectResult: (result: unknown) => Promise<boolean>;
  /** Store the result and return it, or an uncertain-effect result when storing failed. */
  readonly finish: (result: unknown) => Promise<unknown>;
  /** Claim the effect to execute it, or return what an earlier attempt already settled. */
  readonly claimOrReturn: (from: "approved" | "intended") => Promise<unknown | undefined>;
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
  action: string,
  outcome?: "success" | "failure",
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
  fields: Omit<ToolCall, "claimedEffect" | "persistEffectResult" | "finish" | "claimOrReturn">,
): ToolCall {
  const { deps } = ctx;
  const { name, args, applied, approvalBinding } = fields;
  const writeStage = toolStageWriter(ctx, name, fields.audit, fields.effectKey, applied?.effect.id);
  let startedAt: number | undefined;
  const call: ToolCall = {
    ...fields,
    claimedEffect: false,
    persistEffectResult: (result) => {
      if (!applied) return Promise.resolve(true);
      // A handler's error result settles the effect too, but as a failure.
      const failed =
        (typeof result === "object" && result !== null && "error" in result) ||
        isTerminatingReplyResult(result);
      return completeEffect(
        deps,
        applied.effect.id,
        call.claimedEffect ? "executing" : "intended",
        result,
        (tx) =>
          writeStage(
            tx,
            failed ? "tool.failed" : "tool.completed",
            failed ? "failure" : "success",
            startedAt === undefined
              ? undefined
              : { durationMs: Math.max(0, Date.now() - startedAt) },
          ),
      );
    },
    finish: async (result) =>
      (await call.persistEffectResult(result)) ? result : uncertainEffectResult(name, args),
    claimOrReturn: async (from) => {
      let claimed = false;
      try {
        claimed = await claimEffect(
          deps,
          ctx.runId,
          applied!.effect.id,
          from,
          approvalBinding,
          (tx) => writeStage(tx, "tool.started"),
        );
      } catch (error) {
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
