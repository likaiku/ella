import type { MessageBlock } from "@ella/contracts";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { recordEffectApproval } from "../business/business-approval.js";
import type { Prisma } from "../database/client.js";
import { appendEventInTransaction } from "./events.js";
import { changeMessageBlocks } from "./message-blocks.js";

type ApprovalEffect = {
  id: string;
  idempotencyKey: string;
  kind: string;
  approvalRequestHash: string | null;
  approvalDestination: string | null;
  approvalManifestVersion: number | null;
  approvalManifestDigest: string | null;
};

export type MultiApprovalAnswer =
  | {
      status: "pending";
      result: {
        threadId: string;
        seq: number;
        approval: { decision: string; effectKind: string; effectId: string };
      };
    }
  | { status: "final" }
  | { status: "missing" };

/**
 * One person's answer to an effect that needs more than one. Until the recorded count is met the
 * card stays open with the progress under it, and the run stays paused for the next person.
 */
export async function recordMultiApprovalAnswer(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    threadId: string;
    runId: string;
    botId: string;
    answeredByUserId: string;
    requesterUserId: string;
    answer: "allow" | "always" | "deny";
    requiredApprovals: number;
    effect: ApprovalEffect;
    message: { id: string; threadId: string; blocks: unknown };
    pendingBlock: MessageBlock;
  },
): Promise<MultiApprovalAnswer> {
  const outcome = await recordEffectApproval(tx, {
    spaceId: input.spaceId,
    effectId: input.effect.id,
    approverUserId: input.answeredByUserId,
    requesterUserId: input.requesterUserId,
    decision: input.answer === "deny" ? "REJECT" : "APPROVE",
    requiredApprovals: input.requiredApprovals,
  });
  if (!outcome) return { status: "missing" };
  if (outcome.status !== "pending") return { status: "final" };
  const progress = `Approval ${outcome.approvals} of ${outcome.requiredApprovals} recorded.`;
  const edited = changeMessageBlocks(input.message, (block) =>
    block === input.pendingBlock ? { ...block, detail: progress } : block,
  );
  if (!edited) return { status: "missing" };
  await tx.message.update({ where: { id: input.message.id }, data: { blocks: edited.stored } });
  const updated = await appendEventInTransaction(tx, {
    spaceId: input.spaceId,
    threadId: input.message.threadId,
    botId: input.botId,
    type: "thread.message.updated",
    runId: input.runId,
    payload: { messageId: input.message.id, role: "bot", blocks: edited.blocks },
  });
  await recordAuditEventInTransaction(tx, {
    action: "tool.approval",
    actor: { type: "user", id: input.answeredByUserId },
    spaceId: input.spaceId,
    target: { type: "tool", id: input.effect.kind },
    outcome: "success",
    runId: input.runId,
    threadId: input.threadId,
    metadata: {
      decision: input.answer,
      effectId: input.effect.id,
      effectKey: input.effect.idempotencyKey,
      requestHash: input.effect.approvalRequestHash,
      destination: input.effect.approvalDestination,
      manifestVersion: input.effect.approvalManifestVersion,
      manifestDigest: input.effect.approvalManifestDigest,
      approvals: outcome.approvals,
      requiredApprovals: outcome.requiredApprovals,
      pending: true,
    },
  });
  return {
    status: "pending",
    result: {
      threadId: updated.threadId,
      seq: updated.seq,
      approval: {
        decision: input.answer,
        effectKind: input.effect.kind,
        effectId: input.effect.id,
      },
    },
  };
}
