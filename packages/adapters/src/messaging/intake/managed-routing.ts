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
  currentGroupChatRoute,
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

type RoutedMessageDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "sendUserMessage" | "publishSpaceChange">;
  delivery: Pick<MessagingDelivery, "recordIn" | "send">;
};

type InboundMessage = {
  handle: string;
  text: string;
  receivedAt: Date;
  quiet: boolean;
  message: SendUserMessageInput;
};

type RoutingSource = {
  key: { provider: string; workspaceId: string; externalKey: string };
  installationId: string | null;
  conversationId: string;
  senderId: string;
} & (
  | { kind: "direct"; identityId: string }
  | { kind: "group"; membershipId: string; name: string | null }
);

type PolicyRef = Pick<ChannelRoutingDecision, "policyId" | "version">;
type MessageRoute = (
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

async function routeMessage(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  inbound: InboundMessage,
  source: RoutingSource,
): Promise<MessageRoute> {
  if (inbound.quiet) return { kind: "ignored", reason: "owner_stop" };
  if (conversation.takeoverStatus === "closed")
    return { kind: "ignored", reason: "conversation_closed" };
  if (takeoverPausesAgent(conversation)) return { kind: "ignored", reason: "human_takeover" };
  const connectionId = source.installationId;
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
  const binding =
    source.kind === "group"
      ? await currentGroupChatRoute(tx, conversation)
      : await currentDirectChatRoute(tx, conversation);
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
export function sendDirectMessage(
  deps: RoutedMessageDeps,
  inbound: InboundMessage & { identity: DirectMessageIdentity | null },
) {
  const { identity } = inbound;
  return sendRoutedMessage(
    deps,
    inbound,
    identity?.dmThreadId
      ? {
          kind: "direct",
          key: directConversationKey(identity, inbound.message),
          installationId: identity.installationId,
          conversationId: identity.dmThreadId,
          senderId: identity.id,
          identityId: identity.id,
        }
      : null,
  );
}

export function sendMemberGroupMessage(
  deps: RoutedMessageDeps,
  inbound: Omit<InboundMessage, "quiet"> & {
    identity: Pick<DirectMessageIdentity, "provider" | "installationId">;
    membershipId: string;
    senderId: string;
    channel: { threadId: string; name: string | null };
  },
) {
  return sendRoutedMessage(
    deps,
    { ...inbound, quiet: false },
    {
      kind: "group",
      key: {
        provider: inbound.identity.provider,
        workspaceId: inbound.identity.installationId ?? inbound.message.spaceId,
        externalKey: JSON.stringify([
          "group",
          inbound.membershipId,
          inbound.message.botId,
          inbound.message.userId,
        ]),
      },
      installationId: inbound.identity.installationId,
      conversationId: inbound.channel.threadId,
      senderId: inbound.senderId,
      membershipId: inbound.membershipId,
      name: inbound.channel.name,
    },
  );
}

async function sendRoutedMessage(
  { prisma, events, delivery }: RoutedMessageDeps,
  inbound: InboundMessage,
  source: RoutingSource | null,
) {
  const { message } = inbound;
  const sendLegacy = () =>
    events.sendUserMessage({
      ...message,
      ...(inbound.quiet ? { createRun: false } : {}),
    });
  if (!source) return sendLegacy();
  const where = { provider_workspaceId_externalKey: source.key };
  const select = { id: true, thread: { select: { id: true } } } as const;
  let conversation = await prisma.externalConversation.findUnique({ where, select });
  if (
    !conversation &&
    !(
      await readInboundRoutingPolicies(prisma, {
        spaceId: message.spaceId,
        connectionId: source.installationId,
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
          ...source.key,
          conversationId: source.conversationId,
          ...(source.kind === "direct"
            ? { directIdentityId: source.identityId }
            : { groupMembershipId: source.membershipId, displayName: source.name }),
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
  if (!thread) throw new Error("Managed conversation has no Ella thread");
  const lane =
    source.kind === "direct"
      ? { identityId: source.identityId }
      : { identityId: null, threadId: source.conversationId };
  let route: MessageRoute;
  let settled: MessageRoute | undefined;
  const result = await events.sendUserMessage({
    ...message,
    threadId: thread.id,
    allowParallelRun: true,
    linkMessageToRun: true,
    createRun: async (tx) => {
      const row = await lockConversation(tx, conversationId, message.spaceId);
      route = await routeMessage(tx, row, inbound, source);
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
          senderId: source.senderId,
          senderName: "",
          // The encrypted transcript owns the message body.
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
          lane,
          splitOutboundBody(source.key.provider, route.message).map((body, index) => ({
            ...(source.kind === "direct"
              ? { kind: "dm", identityId: source.identityId, directConversationId: conversationId }
              : {
                  kind: "group",
                  threadId: source.conversationId,
                  groupConversationId: conversationId,
                }),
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
  if (settled?.kind === "message") await delivery.send([lane]);
  if (settled) await events.publishSpaceChange?.(message.spaceId, "messagingConversations");
  return result;
}
