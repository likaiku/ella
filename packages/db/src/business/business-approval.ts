import type { Prisma } from "../generated/prisma/client.js";

export type StoredApprovalDecision = "APPROVE" | "REJECT";

export type ApprovalOutcome = {
  status: "approved" | "denied" | "pending";
  /** Distinct approvers that counted, excluding the requester when two are needed. */
  approvals: number;
  requiredApprovals: number;
};

type StoredApproval = { approverUserId: string; decision: string };

/**
 * Whether a person's answer may count toward this effect. The request's own author cannot
 * approve a call that needs two people; their rejection still stops it.
 */
export function approvalCountsFor(input: {
  approverUserId: string;
  requesterUserId: string;
  decision: StoredApprovalDecision;
  requiredApprovals: number;
}): boolean {
  return (
    input.requiredApprovals <= 1 ||
    input.decision === "REJECT" ||
    input.approverUserId !== input.requesterUserId
  );
}

/** A rejection wins at once; otherwise distinct approvals must reach the recorded count. */
export function resolveApprovalOutcome(input: {
  approvals: ReadonlyArray<StoredApproval>;
  requesterUserId: string;
  requiredApprovals: number;
}): ApprovalOutcome {
  const requiredApprovals = Math.max(1, input.requiredApprovals);
  const distinct = new Map<string, StoredApprovalDecision>();
  for (const approval of input.approvals) {
    if (approval.decision !== "APPROVE" && approval.decision !== "REJECT") continue;
    if (!distinct.has(approval.approverUserId)) {
      distinct.set(approval.approverUserId, approval.decision);
    }
  }
  if ([...distinct.values()].includes("REJECT")) {
    return { status: "denied", approvals: 0, requiredApprovals };
  }
  const approvals = [...distinct.entries()].filter(
    ([approverUserId, decision]) =>
      decision === "APPROVE" &&
      approvalCountsFor({
        approverUserId,
        requesterUserId: input.requesterUserId,
        decision,
        requiredApprovals,
      }),
  ).length;
  return {
    status: approvals >= requiredApprovals ? "approved" : "pending",
    approvals,
    requiredApprovals,
  };
}

/**
 * Stores one person's answer and returns the effect's state after it. The unique key on
 * (effectId, approverUserId) makes a repeated click replace that person's answer, not add one.
 */
export async function recordEffectApproval(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    effectId: string;
    approverUserId: string;
    requesterUserId: string;
    decision: StoredApprovalDecision;
    requiredApprovals: number;
    comment?: string;
  },
): Promise<ApprovalOutcome | null> {
  const effect = await tx.externalEffect.findFirst({
    where: { id: input.effectId, spaceId: input.spaceId, status: "intended" },
    select: { id: true },
  });
  if (!effect) return null;
  await tx.externalEffectApproval.upsert({
    where: {
      effectId_approverUserId: {
        effectId: input.effectId,
        approverUserId: input.approverUserId,
      },
    },
    create: {
      spaceId: input.spaceId,
      effectId: input.effectId,
      approverUserId: input.approverUserId,
      decision: input.decision,
      ...(input.comment ? { comment: input.comment } : {}),
    },
    update: { decision: input.decision, ...(input.comment ? { comment: input.comment } : {}) },
  });
  const approvals = await tx.externalEffectApproval.findMany({
    where: { spaceId: input.spaceId, effectId: input.effectId },
    select: { approverUserId: true, decision: true },
  });
  return resolveApprovalOutcome({
    approvals,
    requesterUserId: input.requesterUserId,
    requiredApprovals: input.requiredApprovals,
  });
}
