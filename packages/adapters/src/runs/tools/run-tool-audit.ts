import { humanizeToolName, redactSecrets } from "@ella/core";
import type { AuditEventInput, AuditEventWrite } from "@ella/db";
import { recordAuditEvent } from "@ella/db";
import type { RunContext } from "../assembly/run-context.js";

export const TOOL_EXECUTION_AUDIT_CONTRACT_VERSION = 2;

/** The lifecycle stages shared by every tool execution audit writer. */
export const TOOL_EXECUTION_AUDIT_STAGES = [
  "requested",
  "policy_decided",
  "approved",
  "denied",
  "started",
  "completed",
  "failed",
  "cancelled",
  "cleaned",
] as const;

export type ToolExecutionAuditStage = (typeof TOOL_EXECUTION_AUDIT_STAGES)[number];
export type ToolExecutionAuditAction = `tool.${ToolExecutionAuditStage}`;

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
  manifestDigest?: string;
  requestHash?: string;
  destination?: string | null;
  decision?: "allow" | "ask" | "deny";
  reason?: string;
  effectId?: string;
  effectKey?: string;
  replayed?: boolean;
  environment?: string;
  provider?: string;
  cleanupState?: "none" | "cancelled" | "cleaned";
  approvalBotId?: string;
  approvalToolName?: string;
  approvalManifestVersion?: number;
  approvalManifestDigest?: string;
  approvalRequestedToolName?: string;
  approvalRequestedManifestVersion?: number;
  approvalRequestHash?: string;
  approvalDestination?: string | null;
  approvalApprovedByUserId?: string;
}

const CONTEXT_FIELDS = [
  "policyVersion",
  "authorizationPolicyVersion",
  "authorizationSnapshotVersion",
  "authorizationSnapshotPolicyVersion",
  "authorizationSnapshotRunId",
  "authorizationRoleIds",
  "authorizationDepartmentIds",
  "authorizationReasonCode",
  "authorizationSource",
  "delegatedFromRunId",
  "parentBotId",
  "manifestVersion",
  "manifestDigest",
  "requestHash",
  "destination",
  "decision",
  "reason",
  "effectId",
  "effectKey",
  "replayed",
  "environment",
  "provider",
  "cleanupState",
  "approvalBotId",
  "approvalToolName",
  "approvalManifestVersion",
  "approvalManifestDigest",
  "approvalRequestedToolName",
  "approvalRequestedManifestVersion",
  "approvalRequestHash",
  "approvalDestination",
  "approvalApprovedByUserId",
] as const satisfies readonly (keyof ToolAuditContext)[];

function stageOf(action: ToolExecutionAuditAction): ToolExecutionAuditStage {
  return action.slice("tool.".length) as ToolExecutionAuditStage;
}

function boundedAuditText(value: string, secrets: readonly string[], limit = 256): string {
  return redactSecrets(value, secrets).slice(0, limit);
}

/** A destination identifies where a call went, never its credentials, query or fragment. */
function auditDestination(value: string, secrets: readonly string[]): string {
  const marker = "browser-page/";
  const index = value.indexOf(marker);
  const prefix = index < 0 ? "" : value.slice(0, index + marker.length);
  const rawUrl = index < 0 ? value : value.slice(index + marker.length);
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("not HTTP");
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return boundedAuditText(`${prefix}${url.href}`, secrets, 512);
  } catch {
    return boundedAuditText(value.replace(/Bearer\s+\S+/gi, "Bearer [redacted]"), secrets, 512);
  }
}

/** Bounded identifiers and decision context shared by live and cancellation lifecycle writers. */
export function toolAuditContextMetadata(
  details: ToolAuditContext,
  secrets: readonly string[],
  metadata: AuditEventInput["metadata"] = {},
  stage?: ToolExecutionAuditStage,
): AuditEventInput["metadata"] {
  const context: AuditEventInput["metadata"] = {
    ...metadata,
    ...(stage !== undefined && { stage }),
  };
  for (const field of CONTEXT_FIELDS) {
    const value = details[field];
    if (value === undefined) continue;
    context[field] =
      typeof value !== "string"
        ? value
        : field === "destination" || field === "approvalDestination"
          ? auditDestination(value, secrets)
          : boundedAuditText(
              value,
              secrets,
              field === "authorizationRoleIds" || field === "authorizationDepartmentIds"
                ? 512
                : 256,
            );
  }
  return { ...context, contractVersion: TOOL_EXECUTION_AUDIT_CONTRACT_VERSION };
}

function auditMetadata(
  ctx: RunContext,
  details: ToolAuditContext,
  metadata: AuditEventInput["metadata"],
  stage?: ToolExecutionAuditStage,
): AuditEventInput["metadata"] {
  const provider = details.provider ?? ctx.sandboxPolicy?.providerKind;
  return {
    ...toolAuditContextMetadata(details, ctx.secrets ?? [], metadata, stage),
    botId: ctx.bot.id,
    ...(provider !== undefined && {
      provider,
      sandboxProvider: provider,
    }),
    ...(ctx.sandboxPolicy && {
      sandboxPolicyVersion: ctx.sandboxPolicy.policyVersion,
      providerCapabilityVersion: ctx.sandboxPolicy.providerCapabilityVersion,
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
  action: ToolExecutionAuditAction,
  tool: string,
  outcome: AuditEventInput["outcome"],
  details: ToolAuditContext,
  metadata: AuditEventInput["metadata"] = {},
): AuditEventInput {
  const stage = stageOf(action);
  return {
    action,
    actor: {
      type: "bot",
      id: boundedAuditText(ctx.bot.id, ctx.secrets ?? []),
      label: boundedAuditText(ctx.bot.name, ctx.secrets ?? []),
    },
    spaceId: ctx.run.spaceId,
    target: {
      type: "tool",
      id: boundedAuditText(tool, ctx.secrets ?? []),
      label: boundedAuditText(humanizeToolName(tool), ctx.secrets ?? []),
    },
    outcome,
    runId: ctx.runId,
    threadId: ctx.thread.id,
    metadata: auditMetadata(
      ctx,
      { ...details, cleanupState: details.cleanupState ?? "none" },
      metadata,
      stage,
    ),
  };
}

/** Record a refusal under the unified stage contract; the call remains denied if audit fails. */
export async function auditToolDenied(
  ctx: RunContext,
  tool: string,
  reason: string,
  details: ToolAuditContext,
): Promise<void> {
  await recordAuditEvent(
    toolAuditEventInput(ctx, "tool.denied", tool, "denied", {
      reason,
      ...details,
      decision: "deny",
      cleanupState: details.cleanupState ?? "none",
    }),
  );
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
  const stage = TOOL_EXECUTION_AUDIT_STAGES.find(
    (candidate) => recorded.action === `tool.${candidate}`,
  );
  await recordAuditEvent(
    stage
      ? toolAuditEventInput(
          ctx,
          recorded.action as ToolExecutionAuditAction,
          tool,
          outcome,
          {
            ...details,
            cleanupState: details.cleanupState ?? "none",
          },
          metadata,
        )
      : {
          ...recorded,
          spaceId: ctx.run.spaceId,
          target: { type: "tool", id: tool, label: humanizeToolName(tool) },
          outcome,
          runId: ctx.runId,
          threadId: ctx.thread.id,
          metadata: auditMetadata(ctx, details, metadata),
        },
  );
}

export async function auditToolRequested(
  ctx: RunContext,
  tool: string,
  details: ToolAuditContext,
): Promise<AuditEventWrite> {
  return recordAuditEvent(toolAuditEventInput(ctx, "tool.requested", tool, "success", details));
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
  return recordAuditEvent(
    toolAuditEventInput(ctx, "tool.policy_decided", tool, "success", details),
  );
}

/** Record a validated approval replay before the approved effect is claimed. */
export async function auditToolApproved(
  ctx: RunContext,
  tool: string,
  details: ToolAuditContext,
): Promise<AuditEventWrite> {
  return recordAuditEvent(toolAuditEventInput(ctx, "tool.approved", tool, "success", details));
}
