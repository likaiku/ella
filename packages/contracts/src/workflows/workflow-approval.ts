import * as z from "zod";
import type { BusinessRiskLevel } from "../business/business-risk.js";
import { BusinessRiskLevelSchema } from "../business/business-risk.js";

/**
 * An omitted approval risk stays valid so a published node can still pause.
 * It is recorded as the same fail-closed business risk used when a tool effect is unknown.
 */
export const WORKFLOW_APPROVAL_RISK_WHEN_UNSET: BusinessRiskLevel = "HIGH_RISK_WRITE";

export const WORKFLOW_APPROVAL_COMMENT_MAX = 2_000;

export const WorkflowApprovalCommentSchema = z
  .string()
  .trim()
  .min(1)
  .max(WORKFLOW_APPROVAL_COMMENT_MAX);

export const WORKFLOW_APPROVAL_DECIDED_KIND = "approval.decided";

export const WorkflowApprovalDecidedPayloadSchema = z
  .object({
    approvalId: z.string().min(1),
    decision: z.enum(["approved", "rejected"]),
    riskLevel: z.string().min(1).max(200),
    decisionNote: WorkflowApprovalCommentSchema.optional(),
  })
  .strict();

export type WorkflowApprovalDecidedPayload = z.infer<typeof WorkflowApprovalDecidedPayloadSchema>;

/** A recognized business risk, or null when the node config names something else. */
export function workflowApprovalNodeRisk(
  config: Record<string, unknown>,
): BusinessRiskLevel | null {
  if (config.riskLevel === undefined) return WORKFLOW_APPROVAL_RISK_WHEN_UNSET;
  const parsed = BusinessRiskLevelSchema.safeParse(config.riskLevel);
  return parsed.success ? parsed.data : null;
}

/**
 * An omitted group stays unbound. A present value that is not a role id is invalid,
 * so the caller can fail closed instead of treating it as unbound.
 */
export function readWorkflowApproverGroupId(
  config: Record<string, unknown>,
): string | null | undefined {
  if (!Object.hasOwn(config, "approverGroupId") || config.approverGroupId == null) return null;
  if (typeof config.approverGroupId !== "string" || config.approverGroupId.length === 0) {
    return undefined;
  }
  return config.approverGroupId;
}

/**
 * Review reads return the stored level. A legacy free-text value is left as stored
 * so the screen does not relabel it.
 */
export function readStoredWorkflowApprovalRisk(stored: string): string {
  const parsed = BusinessRiskLevelSchema.safeParse(stored);
  return parsed.success ? parsed.data : stored;
}

export function workflowApprovalComment(
  value: string | undefined,
): { ok: true; comment?: string } | { ok: false } {
  if (value === undefined) return { ok: true };
  const parsed = WorkflowApprovalCommentSchema.safeParse(value);
  if (!parsed.success) return { ok: false };
  return { ok: true, comment: parsed.data };
}
