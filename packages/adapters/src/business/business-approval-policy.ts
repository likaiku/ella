import type { ToolEffect, ToolRisk } from "@ella/adapter-kit";
import type { BusinessApprovalModes, BusinessRiskLevel } from "@ella/contracts";
import {
  BusinessApprovalModesSchema,
  DEFAULT_BUSINESS_APPROVAL_MODES,
  requiredApprovalsWhenAsked,
} from "@ella/contracts";
import type { PrismaClient } from "@ella/db";
import { readJsonColumn } from "@ella/db";
import { businessRiskFor } from "./business-risk.js";

type PolicyDb = Pick<PrismaClient, "businessApprovalPolicy">;

/** The Space's saved modes, or the defaults that match `approvalRequiredFor` when none is saved. */
export async function loadBusinessApprovalModes(
  db: PolicyDb,
  spaceId: string,
): Promise<BusinessApprovalModes> {
  // Test doubles for the executor often carry only the delegates a call touches.
  if (!db.businessApprovalPolicy) return { ...DEFAULT_BUSINESS_APPROVAL_MODES };
  const row = await db.businessApprovalPolicy.findUnique({
    where: { spaceId },
    select: { id: true, approvalModes: true },
  });
  if (!row) return { ...DEFAULT_BUSINESS_APPROVAL_MODES };
  return readJsonColumn(
    BusinessApprovalModesSchema,
    row.approvalModes,
    { table: "business_approval_policies", column: "approvalModes", id: row.id },
    "reject",
  );
}

/**
 * What an effect records for the card: the policy's count for the manifest's risk, never below
 * the one person the tool policy already required. The risk comes only from the manifest.
 */
export function effectApprovalRequirements(
  modes: BusinessApprovalModes,
  manifest: { effect: ToolEffect; risk: ToolRisk },
): { requiredApprovals: number; risk: BusinessRiskLevel } {
  const risk = businessRiskFor(manifest);
  return { requiredApprovals: requiredApprovalsWhenAsked(modes, risk), risk };
}
