import type { InboundRoutingFailureReason, MessageBlock } from "@ella/contracts";
import { WIDGET_CONNECTION_PROVIDER } from "@ella/contracts";
import type { ChannelRoutingDecision } from "@ella/core";
import {
  matchChannelRoutingPolicy,
  takeoverPausesAgent,
  takeoverStatusAfterExpiry,
} from "@ella/core";
import type { Prisma, TakeoverConversation } from "@ella/db";
import {
  agentCanUseChannel,
  appendEventInTransaction,
  createThreadMessageInTransaction,
  readInboundRoutingPolicies,
  recordAuditEventInTransaction,
} from "@ella/db";

type PolicyRef = Pick<ChannelRoutingDecision, "policyId" | "version">;

export type WidgetMessageRoute = (
  | { kind: "agent"; botId: string }
  | { kind: "message"; message: string }
  | { kind: "handoff" }
  | { kind: "ignored"; reason: "human_takeover" | "conversation_closed" }
  | { kind: "failed"; reason: InboundRoutingFailureReason }
) & { policy?: PolicyRef };

type WidgetRouteConnection = { id: string; botId: string; userId: string };

export async function routeWidgetMessage(
  tx: Prisma.TransactionClient,
  input: {
    conversation: TakeoverConversation;
    connection: WidgetRouteConnection;
    origin: string;
    content: string;
    receivedAt: Date;
    now: Date;
  },
): Promise<WidgetMessageRoute> {
  const { conversation, connection, receivedAt, now } = input;
  if (conversation.takeoverStatus === "closed") {
    return { kind: "ignored", reason: "conversation_closed" };
  }
  if (takeoverPausesAgent(conversation, now)) {
    return { kind: "ignored", reason: "human_takeover" };
  }
  const policies = await readInboundRoutingPolicies(tx, {
    spaceId: conversation.spaceId,
    connectionId: connection.id,
  });
  const decision = matchChannelRoutingPolicy(policies, {
    connectionId: connection.id,
    text: input.content,
    at: receivedAt,
    takeoverStatus: takeoverStatusAfterExpiry(conversation, now) ?? conversation.takeoverStatus,
  });
  if (!decision && policies.length) return { kind: "failed", reason: "routing_unmatched" };

  const botId = decision?.kind === "agent" ? decision.botId : connection.botId;
  const policy = decision ? { policyId: decision.policyId, version: decision.version } : undefined;
  const live = await tx.messagingInstallation.findFirst({
    where: {
      id: connection.id,
      provider: WIDGET_CONNECTION_PROVIDER,
      spaceId: conversation.spaceId,
      userId: connection.userId,
      botId: connection.botId,
      status: "active",
      widgetOrigins: { has: input.origin },
      bot: { spaceId: conversation.spaceId, archivedAt: null },
      user: { deactivatedAt: null },
    },
    select: { space: { select: { organizationId: true } }, bot: { select: { userId: true } } },
  });
  if (!live) return { kind: "failed", reason: "routing_unavailable", policy };
  const target =
    botId === connection.botId
      ? live.bot
      : await tx.bot.findFirst({
          where: { id: botId, spaceId: conversation.spaceId, archivedAt: null },
          select: { userId: true },
        });
  if (
    !target ||
    !(await agentCanUseChannel(
      tx,
      { spaceId: conversation.spaceId, userId: connection.userId, botId },
      live.space.organizationId,
      {
        botOwner: target.userId,
        connection: { id: connection.id, ownerUserId: connection.userId },
      },
    ))
  ) {
    return { kind: "failed", reason: "routing_unavailable", policy };
  }
  return decision ? { ...decision, policy } : { kind: "agent", botId };
}

export async function recordWidgetRouting(
  tx: Prisma.TransactionClient,
  input: {
    route: WidgetMessageRoute;
    inboundId: string;
    conversationId: string;
    threadId: string;
    spaceId: string;
    defaultBotId: string;
    messageId: string;
    runId: string | null;
  },
): Promise<boolean> {
  const { route, conversationId, spaceId, threadId } = input;
  const reason =
    route.kind === "ignored" || route.kind === "failed"
      ? route.reason
      : { agent: null, handoff: "routing_handoff", message: "routing_reply" }[route.kind];
  const claimed = await tx.externalMessage.updateMany({
    where: { id: input.inboundId, status: "received" },
    data: {
      status: input.runId ? "running" : route.kind === "failed" ? "routing_failed" : "ignored",
      engagementReason: reason,
      routingPolicyId: route.policy?.policyId ?? null,
      routingPolicyVersion: route.policy?.version ?? null,
      threadMessageId: input.messageId,
      ...(input.runId ? { runId: input.runId } : {}),
    },
  });
  if (claimed.count !== 1) return false;

  if (route.kind === "failed") {
    await recordAuditEventInTransaction(tx, {
      action: "messaging.routing.failed",
      actor: { type: "system" },
      spaceId,
      target: { type: "external_message", id: input.inboundId },
      outcome: "failure",
      metadata: { reason, policyId: route.policy?.policyId, policyVersion: route.policy?.version },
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
    const blocks: MessageBlock[] = [{ kind: "text", text: route.message }];
    const reply = await createThreadMessageInTransaction(tx, {
      threadId,
      botId: input.defaultBotId,
      role: "bot",
      blocks,
    });
    await tx.externalMessage.create({
      data: {
        externalConversationId: conversationId,
        providerEventId: `widget-routing:${input.inboundId}`,
        kind: "direct",
        senderId: input.defaultBotId,
        senderName: "Agent",
        senderIsBot: true,
        content: route.message,
        threadMessageId: reply.id,
        status: "delivered",
        engagementReason: "routing_reply",
      },
    });
    await appendEventInTransaction(tx, {
      spaceId,
      threadId,
      botId: input.defaultBotId,
      type: "thread.message.created",
      payload: { messageId: reply.id, role: "bot", blocks },
    });
  }
  return true;
}
