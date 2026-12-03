import type { InboundRoutingFailureReason } from "@ella/contracts";
import type { ChannelRoutingDecision } from "@ella/core";
import {
  matchChannelRoutingPolicy,
  messagingThreadRoute,
  takeoverStatusAfterExpiry,
} from "@ella/core";
import type { Prisma, TakeoverConversation } from "@ella/db";
import { agentCanUseChannel, currentTeamChatRoute, readInboundRoutingPolicies } from "@ella/db";

type PolicyRef = Pick<ChannelRoutingDecision, "policyId" | "version">;

export type TeamChatPolicyRoute =
  | ChannelRoutingDecision
  | { kind: "failed"; reason: InboundRoutingFailureReason; policy?: PolicyRef };

export async function selectTeamChatPolicyRoute(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  inbound: { content: string; createdAt: Date },
): Promise<TeamChatPolicyRoute | null> {
  const address = messagingThreadRoute(conversation.conversationId);
  const connectionId = address?.installationId ?? null;
  const policies = await readInboundRoutingPolicies(tx, {
    spaceId: conversation.spaceId,
    connectionId,
  });
  if (!policies.length) return null;

  const route = matchChannelRoutingPolicy(policies, {
    connectionId,
    text: inbound.content,
    at: inbound.createdAt,
    takeoverStatus: takeoverStatusAfterExpiry(conversation) ?? conversation.takeoverStatus,
  });
  if (!route) return { kind: "failed", reason: "routing_unmatched" };
  const failed = {
    kind: "failed",
    reason: "routing_unavailable",
    policy: { policyId: route.policyId, version: route.version },
  } as const;
  const binding = await currentTeamChatRoute(tx, conversation);
  if (!binding) return failed;

  const botId = route.kind === "agent" ? route.botId : conversation.botId;
  const target =
    botId === conversation.botId
      ? { userId: binding.botOwner }
      : await tx.bot.findFirst({
          where: { id: botId, spaceId: conversation.spaceId, archivedAt: null },
          select: { userId: true },
        });
  if (
    !target ||
    !(await agentCanUseChannel(tx, { ...conversation, botId }, binding.organizationId, {
      botOwner: target.userId,
      connection: binding.connection,
    }))
  ) {
    return failed;
  }
  return route;
}
