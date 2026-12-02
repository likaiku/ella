import type { InboundRoutingFailureReason } from "@ella/contracts";
import type { ChannelRoutingDecision } from "@ella/core";
import {
  matchChannelRoutingPolicy,
  takeoverPausesAgent,
  takeoverStatusAfterExpiry,
} from "@ella/core";
import type {
  Prisma,
  PrismaClient,
  SendUserMessageInput,
  TakeoverConversation,
  ThreadEvents,
} from "@ella/db";
import {
  agentCanUseChannel,
  currentDirectChatRoute,
  isUniqueViolation,
  lockConversation,
  readInboundRoutingPolicies,
  recordAuditEventInTransaction,
} from "@ella/db";
import type { MessagingDelivery } from "../messaging-delivery.js";
import { splitOutboundBody } from "../messaging-platforms.js";

export type DirectMessageIdentity = Pick<
  Prisma.MessagingIdentityGetPayload<object>,
  "id" | "provider" | "installationId" | "dmThreadId"
>;

export type DirectMessageDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "sendUserMessage" | "publishSpaceChange">;
  delivery: Pick<MessagingDelivery, "recordIn" | "send">;
};

type DirectInbound = {
  identity: DirectMessageIdentity | null;
  handle: string;
  text: string;
  receivedAt: Date;
  quiet: boolean;
  message: SendUserMessageInput;
};

type PolicyRef = Pick<ChannelRoutingDecision, "policyId" | "version">;
type DirectRoute = (
  | { kind: "agent"; botId: string }
  | { kind: "message"; message: string }
  | { kind: "handoff" }
  | { kind: "ignored"; reason: "human_takeover" | "conversation_closed" | "owner_stop" }
  | { kind: "failed"; reason: InboundRoutingFailureReason }
) & { policy?: PolicyRef };

export function directConversationKey(
  identity: Pick<DirectMessageIdentity, "id" | "provider" | "installationId">,
  origin: Pick<SendUserMessageInput, "spaceId" | "botId" | "userId">,
) {
  return {
    provider: identity.provider,
    workspaceId: identity.installationId ?? origin.spaceId,
    externalKey: JSON.stringify(["direct", identity.id, origin.botId, origin.userId]),
  };
}

async function routeDirectMessage(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  inbound: DirectInbound,
): Promise<DirectRoute> {
  if (inbound.quiet) return { kind: "ignored", reason: "owner_stop" };
  if (conversation.takeoverStatus === "closed")
    return { kind: "ignored", reason: "conversation_closed" };
  if (takeoverPausesAgent(conversation)) return { kind: "ignored", reason: "human_takeover" };
  const connectionId = inbound.identity?.installationId ?? null;
  const policies = await readInboundRoutingPolicies(tx, {
    spaceId: conversation.spaceId,
    connectionId,
  });
  const decision = matchChannelRoutingPolicy(policies, {
    connectionId,
    text: inbound.text,
    at: inbound.receivedAt,
    takeoverStatus: takeoverStatusAfterExpiry(conversation) ?? conversation.takeoverStatus,
  });
  if (!decision && policies.length) return { kind: "failed", reason: "routing_unmatched" };
  const policy = decision ? { policyId: decision.policyId, version: decision.version } : undefined;
  const binding = await currentDirectChatRoute(tx, conversation);
  if (!binding) return { kind: "failed", reason: "routing_unavailable", policy };
  const botId = decision?.kind === "agent" ? decision.botId : conversation.botId;
  const target =
    botId === conversation.botId
      ? { userId: binding.botOwner }
      : await tx.bot.findFirst({
          where: { id: botId, spaceId: conversation.spaceId, archivedAt: null },
          select: { userId: true },
        });
  if (
    !target ||
    !(await agentCanUseChannel(
      tx,
      { spaceId: conversation.spaceId, userId: conversation.userId, botId },
      binding.organizationId,
      {
        botOwner: target.userId,
        connection: binding.connection,
      },
    ))
  ) {
    return { kind: "failed", reason: "routing_unavailable", policy };
  }
  return decision ? { ...decision, policy } : { kind: "agent", botId };
}

/** The provider's private chat has its own transcript once a published policy reaches it. */
export async function sendDirectMessage(
  { prisma, events, delivery }: DirectMessageDeps,
  inbound: DirectInbound,
) {
  const { identity, message } = inbound;
  const sendLegacy = () =>
    events.sendUserMessage({
      ...message,
      ...(inbound.quiet ? { createRun: false } : {}),
    });
  if (!identity?.dmThreadId) return sendLegacy();
  const key = directConversationKey(identity, message);
  const where = { provider_workspaceId_externalKey: key };
  const select = { id: true, thread: { select: { id: true } } } as const;
  let conversation = await prisma.externalConversation.findUnique({ where, select });
  if (
    !conversation &&
    !(
      await readInboundRoutingPolicies(prisma, {
        spaceId: message.spaceId,
        connectionId: identity.installationId,
      })
    ).length
  )
    return sendLegacy();

  // If the event was accepted before policies applied, its original thread still owns its replay.
  if (message.clientNonce) {
    const nonce = {
      threadId_clientNonce: { threadId: message.threadId, clientNonce: message.clientNonce },
    };
    if (
      (await prisma.message.findUnique({ where: nonce, select: { id: true } })) ||
      (await prisma.prunedMessageNonce.findUnique({ where: nonce, select: { messageId: true } }))
    )
      return sendLegacy();
  }

  if (!conversation) {
    try {
      conversation = await prisma.externalConversation.create({
        data: {
          ...key,
          conversationId: identity.dmThreadId,
          directIdentityId: identity.id,
          spaceId: message.spaceId,
          botId: message.botId,
          userId: message.userId,
          thread: { create: { spaceId: message.spaceId, userId: message.userId } },
        },
        select,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      conversation = await prisma.externalConversation.findUniqueOrThrow({ where, select });
    }
  }
  const { id: conversationId, thread } = conversation;
  if (!thread) throw new Error("Direct conversation has no Ella thread");
  let route: DirectRoute;
  let settled: DirectRoute | undefined;
  const result = await events.sendUserMessage({
    ...message,
    threadId: thread.id,
    allowParallelRun: true,
    linkMessageToRun: true,
    createRun: async (tx) => {
      const row = await lockConversation(tx, conversationId, message.spaceId);
      route = await routeDirectMessage(tx, row, inbound);
      return route.kind === "agent" ? { botId: route.botId } : false;
    },
    claim: async (tx, { messageId, runId }) => {
      const state = {
        agent: "running",
        failed: "routing_failed",
        handoff: "ignored",
        ignored: "ignored",
        message: "delivered",
      }[route.kind];
      const reason =
        route.kind === "failed" || route.kind === "ignored"
          ? route.reason
          : { agent: null, handoff: "routing_handoff", message: "routing_reply" }[route.kind];
      const saved = await tx.externalMessage.create({
        data: {
          externalConversationId: conversationId,
          providerEventId: inbound.handle,
          senderId: identity.id,
          senderName: "",
          // A DM's body belongs in its encrypted thread message.
          content: "",
          status: state,
          engagementReason: reason,
          routingPolicyId: route.policy?.policyId,
          routingPolicyVersion: route.policy?.version,
          threadMessageId: messageId,
          runId,
        },
        select: { id: true },
      });
      if (route.kind === "failed") {
        await recordAuditEventInTransaction(tx, {
          action: "messaging.routing.failed",
          actor: { type: "system" },
          spaceId: message.spaceId,
          target: { type: "external_message", id: saved.id },
          outcome: "failure",
          metadata: {
            reason,
            policyId: route.policy?.policyId,
            policyVersion: route.policy?.version,
          },
        });
      } else if (route.kind === "handoff") {
        await tx.externalConversation.update({
          where: { id: conversationId },
          data: {
            takeoverStatus: "waiting_human",
            takeoverUserId: null,
            takeoverStartedAt: null,
            takeoverExpiresAt: null,
          },
        });
      } else if (route.kind === "message") {
        await delivery.recordIn(
          tx,
          { identityId: identity.id },
          splitOutboundBody(identity.provider, route.message).map((body, index) => ({
            kind: "dm",
            identityId: identity.id,
            directConversationId: conversationId,
            idempotencyKey: `external-message:${saved.id}:${index}`,
            sourceMessageId: messageId,
            body,
          })),
        );
      }
      settled = route;
      return true;
    },
  });
  if (settled?.kind === "message") await delivery.send([{ identityId: identity.id }]);
  if (settled) await events.publishSpaceChange?.(message.spaceId, "messagingConversations");
  return result;
}
