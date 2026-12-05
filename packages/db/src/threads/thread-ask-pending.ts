import { MessageBlock as MessageBlockSchema } from "@ella/contracts";
import type { Prisma } from "../database/client.js";
import { readMessageBlocks } from "./message-blocks.js";

/**
 * The first unanswered ask in one stored message, read entry by entry so a sibling block the current
 * schema rejects cannot hide the card. `entry` is the row's own object, so a write-back can replace
 * exactly that block with `changeMessageBlocks` and leave the rest as they were stored.
 */
export function pendingAskIn(message: { id: string; blocks: unknown }) {
  for (const block of readMessageBlocks(message).blocks) {
    if (block.kind !== "ask" || block.status === "answered") continue;
    const parsed = MessageBlockSchema.safeParse(block);
    if (parsed.success && parsed.data.kind === "ask") {
      return { entry: block, ask: parsed.data };
    }
  }
  return undefined;
}

export async function findPendingAsk(
  tx: Prisma.TransactionClient,
  input: { threadId: string; runId: string },
) {
  const messages = await tx.message.findMany({
    where: {
      threadId: input.threadId,
      runId: input.runId,
      role: "bot",
    },
    orderBy: { seq: "desc" },
    take: 50,
    select: { id: true, blocks: true },
  });
  for (const message of messages) {
    const pendingAsk = pendingAskIn(message);
    if (pendingAsk) return { messageId: message.id, pendingAsk: pendingAsk.ask };
  }
  return null;
}
