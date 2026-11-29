import { humanizeToolName } from "@ella/core";
import type { AuditEventInput, AuditEventWrite } from "@ella/db";
import { recordAuditEvent } from "@ella/db";
import type { RunContext } from "../assembly/run-context.js";

/**
 * What an audit row says about the decision behind a tool call: which policy decided, which
 * manifest version answered, the canonical request digest and where it would go. Identifiers and
 * kinds only, never request content.
 */
export interface ToolAuditContext {
  policyVersion?: number;
  authorizationPolicyVersion?: number;
  authorizationSnapshotVersion?: number;
  authorizationSnapshotPolicyVersion?: number;
  authorizationSnapshotRunId?: string;
  authorizationRoleIds?: string;
  authorizationDepartmentIds?: string;
  authorizationReasonCode?: string;
  authorizationSource?: "live" | "frozen_ceiling" | "child_ceiling";
  delegatedFromRunId?: string;
  parentBotId?: string;
  manifestVersion?: number;
  requestHash?: string;
  destination?: string | null;
  decision?: "allow" | "ask" | "deny";
  effectId?: string;
  effectKey?: string;
  replayed?: boolean;
}

function auditMetadata(
  ctx: RunContext,
  details: ToolAuditContext,
  metadata: AuditEventInput["metadata"],
): AuditEventInput["metadata"] {
  return {
    ...metadata,
    ...(details.policyVersion !== undefined && { policyVersion: details.policyVersion }),
    ...(details.authorizationPolicyVersion !== undefined && {
      authorizationPolicyVersion: details.authorizationPolicyVersion,
    }),
    ...(details.authorizationSnapshotVersion !== undefined && {
      authorizationSnapshotVersion: details.authorizationSnapshotVersion,
    }),
    ...(details.authorizationSnapshotPolicyVersion !== undefined && {
      authorizationSnapshotPolicyVersion: details.authorizationSnapshotPolicyVersion,
    }),
    ...(details.authorizationSnapshotRunId !== undefined && {
      authorizationSnapshotRunId: details.authorizationSnapshotRunId,
    }),
    ...(details.authorizationRoleIds !== undefined && {
      authorizationRoleIds: details.authorizationRoleIds.slice(0, 512),
    }),
    ...(details.authorizationDepartmentIds !== undefined && {
      authorizationDepartmentIds: details.authorizationDepartmentIds.slice(0, 512),
    }),
    ...(details.authorizationReasonCode !== undefined && {
      authorizationReasonCode: details.authorizationReasonCode,
    }),
    ...(details.authorizationSource !== undefined && {
      authorizationSource: details.authorizationSource,
    }),
    ...(details.delegatedFromRunId !== undefined && {
      delegatedFromRunId: details.delegatedFromRunId,
    }),
    ...(details.parentBotId !== undefined && { parentBotId: details.parentBotId }),
    ...(details.manifestVersion !== undefined && { manifestVersion: details.manifestVersion }),
    ...(details.requestHash !== undefined && { requestHash: details.requestHash }),
    ...(details.destination !== undefined && { destination: details.destination }),
    ...(details.decision !== undefined && { decision: details.decision }),
    ...(details.effectId !== undefined && { effectId: details.effectId }),
    ...(details.effectKey !== undefined && { effectKey: details.effectKey }),
    ...(details.replayed !== undefined && { replayed: details.replayed }),
    ...(ctx.sandboxPolicy && {
      sandboxProvider: ctx.sandboxPolicy.providerKind,
      vaultMode: ctx.sandboxPolicy.credentials.mode,
    }),
  };
}

/** The audit store refused the write that had to commit with a tool's state change. */
export class AuditUnavailableError extends Error {}

export function isAuditUnavailable(error: unknown): error is AuditUnavailableError {
  return error instanceof AuditUnavailableError;
}

/** The row one lifecycle stage of a tool call leaves, written by the caller in its transaction. */
export function toolAuditEventInput(
  ctx: RunContext,
  action: string,
  tool: string,
  outcome: AuditEventInput["outcome"],
  details: ToolAuditContext,
  metadata: AuditEventInput["metadata"] = {},
): AuditEventInput {
  return {
    action,
    actor: { type: "bot", id: ctx.bot.id, label: ctx.bot.name },
    spaceId: ctx.run.spaceId,
    target: { type: "tool", id: tool, label: humanizeToolName(tool) },
    outcome,
    runId: ctx.runId,
    threadId: ctx.thread.id,
    metadata: auditMetadata(ctx, details, metadata),
  };
}

/** A bot's consequential tool call, recorded in its organization's audit log. */
export async function auditToolCall(
  ctx: RunContext,
  tool: string,
  outcome: "success" | "failure" | "denied",
  metadata: AuditEventInput["metadata"],
  recorded: Pick<AuditEventInput, "action" | "actor"> = {
    action: "tool.call",
    actor: { type: "bot", id: ctx.bot.id, label: ctx.bot.name },
  },
  details: ToolAuditContext = {},
): Promise<void> {
  await recordAuditEvent({
    ...recorded,
    spaceId: ctx.run.spaceId,
    target: { type: "tool", id: tool, label: humanizeToolName(tool) },
    outcome,
    runId: ctx.runId,
    threadId: ctx.thread.id,
    metadata: auditMetadata(ctx, details, metadata),
  });
}

/**
 * Record the policy decision for a consequential call, before its handler or approval card sees
 * it. A `failed` write tells the gate to refuse the call: a side effect must not run while the
 * audit store that is installed could not record the decision.
 */
export async function auditToolDecision(
  ctx: RunContext,
  tool: string,
  details: ToolAuditContext & { decision: "allow" | "ask" },
): Promise<AuditEventWrite> {
  return recordAuditEvent({
    action: "tool.decision",
    actor: { type: "bot", id: ctx.bot.id, label: ctx.bot.name },
    spaceId: ctx.run.spaceId,
    target: { type: "tool", id: tool, label: humanizeToolName(tool) },
    outcome: "success",
    runId: ctx.runId,
    threadId: ctx.thread.id,
    metadata: auditMetadata(ctx, details, {}),
  });
}
