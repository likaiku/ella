import * as z from "zod";
import type { BusinessRiskLevel } from "./business-risk.js";

/** How a Space answers an approval the tool policy already requires. It never grants access. */
export const BusinessApprovalModeSchema = z.enum(["AUTO", "SINGLE", "DUAL"]);
export type BusinessApprovalMode = z.infer<typeof BusinessApprovalModeSchema>;

/**
 * One mode per business risk level. `AUTO` adds no approver, `SINGLE` needs one and `DUAL`
 * needs two different people; the tool policy still decides whether a call asks at all.
 */
export const BusinessApprovalModesSchema = z.strictObject({
  READ_ONLY: BusinessApprovalModeSchema,
  LOW_RISK_WRITE: BusinessApprovalModeSchema,
  HIGH_RISK_WRITE: BusinessApprovalModeSchema,
  FINANCIAL: BusinessApprovalModeSchema,
  EXTERNAL_COMMUNICATION: BusinessApprovalModeSchema,
});
export type BusinessApprovalModes = z.infer<typeof BusinessApprovalModesSchema>;

export const BusinessApprovalPolicyV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  approvalModes: BusinessApprovalModesSchema,
});
export type BusinessApprovalPolicyV1 = z.infer<typeof BusinessApprovalPolicyV1Schema>;

/** Mirrors `approvalRequiredFor` before a Space saves a policy of its own. */
export const DEFAULT_BUSINESS_APPROVAL_MODES: BusinessApprovalModes = {
  READ_ONLY: "AUTO",
  LOW_RISK_WRITE: "AUTO",
  HIGH_RISK_WRITE: "SINGLE",
  FINANCIAL: "SINGLE",
  EXTERNAL_COMMUNICATION: "SINGLE",
};

export function parseBusinessApprovalPolicy(value: unknown): BusinessApprovalPolicyV1 {
  return BusinessApprovalPolicyV1Schema.parse(value);
}

export function approvalCountForMode(mode: BusinessApprovalMode): number {
  return mode === "DUAL" ? 2 : mode === "SINGLE" ? 1 : 0;
}

/** How many approvals the policy asks for on a risk level, before the tool policy is consulted. */
export function requiredApprovalsForRisk(
  modes: BusinessApprovalModes,
  risk: BusinessRiskLevel,
): number {
  return approvalCountForMode(modes[risk]);
}

/**
 * The count stored on an effect. A call that reached the approval card always needs one person,
 * so `AUTO` cannot turn the tool policy's ask into an automatic approval.
 */
export function requiredApprovalsWhenAsked(
  modes: BusinessApprovalModes,
  risk: BusinessRiskLevel,
): number {
  return Math.max(1, requiredApprovalsForRisk(modes, risk));
}
