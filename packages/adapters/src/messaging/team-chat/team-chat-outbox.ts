import type { JobPublisher } from "@ella/adapter-kit";
import { messagingSendJobKey } from "@ella/adapter-kit";
import { botMessageMaxHops } from "@ella/core";
import type { Prisma, TakeoverConversation } from "@ella/db";
import { CHAT_ROUTE_ORIGIN, runAsSystemInTransaction } from "@ella/db";
import { loadRunOrigin } from "../../runs/lifecycle/run-origin.js";
import { teamChatRoomAddress } from "./team-chat-messaging.js";

export const WAITING_MESSAGING_SEND = ["pending", "retry"];
export const TEAM_CHAT_ORIGIN = {
  replyThreadId: true,
  externalConversation: { select: CHAT_ROUTE_ORIGIN },
} as const;

export const DIRECT_TEAM_REPLY_KEY = "external-message:";
export const DELEGATED_TEAM_REPLY_KEY = "team-chat-run:";

export async function findExternalOrigin(
  db: Pick<Prisma.TransactionClient, "message" | "externalMessage" | "run">,
  sourceMessageId: string | null,
) {
  let current: string | null = sourceMessageId;
  const visited = new Set<string>();
  const maxHops = botMessageMaxHops();
  for (let depth = 0; current && depth <= maxHops; depth += 1) {
    const source = await db.message.findUnique({
      where: { id: current },
      select: { replyTo: { select: { runId: true } } },
    });
    const parentRunId = source?.replyTo?.runId;
    if (!parentRunId || visited.has(parentRunId)) return null;
    visited.add(parentRunId);
    const external = await db.externalMessage.findUnique({
      where: { runId: parentRunId },
      select: TEAM_CHAT_ORIGIN,
    });
    if (external) {
      const { directIdentityId, groupMembershipId } = external.externalConversation;
      return directIdentityId || groupMembershipId ? null : external;
    }
    const parent = await db.run.findUnique({
      where: { id: parentRunId },
      select: { sourceMessageId: true },
    });
    current = parent?.sourceMessageId ?? null;
  }
  return null;
}

async function isReplyFromConversation(
  tx: Prisma.TransactionClient,
  key: string,
  conversation: Pick<TakeoverConversation, "id" | "spaceId">,
) {
  if (key.startsWith(DIRECT_TEAM_REPLY_KEY)) {
    const id = key.slice(DIRECT_TEAM_REPLY_KEY.length).split(":", 1)[0];
    return Boolean(
      id &&
        (await tx.externalMessage.findFirst({
          where: { id, externalConversationId: conversation.id },
          select: { id: true },
        })),
    );
  }

  const run = await tx.run.findFirst({
    where: { id: key.slice(DELEGATED_TEAM_REPLY_KEY.length), spaceId: conversation.spaceId },
    select: {
      id: true,
      botId: true,
      spaceId: true,
      userId: true,
      trigger: true,
      delegatedFromRunId: true,
      sourceMessageId: true,
    },
  });
  if (!run) return false;
  if (run.trigger === "helper_result") {
    const origin = await loadRunOrigin(tx, run);
    return origin?.thread.externalConversationId === conversation.id;
  }
  return (
    (await findExternalOrigin(tx, run.sourceMessageId))?.externalConversation.id === conversation.id
  );
}

/** The caller holds the conversation lock. The outbox row decides claims racing takeover. */
export async function cancelQueuedTeamReplies(
  tx: Prisma.TransactionClient,
  conversation: Pick<TakeoverConversation, "id" | "spaceId" | "conversationId">,
  jobs: Pick<JobPublisher, "cancelIn">,
) {
  // An external room address can be shared across Spaces. It only narrows the lookup.
  await runAsSystemInTransaction(
    tx,
    "cancel recorded bot replies for the locked conversation",
    async () => {
      const room = teamChatRoomAddress(conversation.conversationId);
      const queued = await tx.messagingOutbound.findMany({
        where: {
          kind: "team",
          status: { in: WAITING_MESSAGING_SEND },
          AND: [
            {
              OR: [
                { threadId: { in: [room, conversation.conversationId] } },
                { threadId: { startsWith: `${room}:` } },
              ],
            },
            {
              OR: [
                { idempotencyKey: { startsWith: DIRECT_TEAM_REPLY_KEY } },
                { idempotencyKey: { startsWith: DELEGATED_TEAM_REPLY_KEY } },
              ],
            },
          ],
        },
        select: { id: true, idempotencyKey: true },
      });
      for (const row of queued) {
        if (!(await isReplyFromConversation(tx, row.idempotencyKey, conversation))) continue;
        const { count } = await tx.messagingOutbound.updateMany({
          where: { id: row.id, status: { in: WAITING_MESSAGING_SEND } },
          data: { status: "cancelled", body: "" },
        });
        if (count) await jobs.cancelIn(tx, messagingSendJobKey(row.id));
      }
    },
  );
}
