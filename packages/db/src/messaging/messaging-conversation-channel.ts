import { evaluateAuthorization, messagingThreadRoute } from "@ella/core";
import { accountDeactivated } from "../account/account-status.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { messagingIdentityUsesOrganizationTools, teamChatRunClientNonce } from "./messaging.js";
import type { TakeoverConversation } from "./messaging-takeover.js";

export type DirectChatOrigin = Pick<
  TakeoverConversation,
  "id" | "directIdentityId" | "spaceId" | "botId" | "provider" | "workspaceId" | "userId"
>;

export const DIRECT_CHAT_ORIGIN = {
  id: true,
  directIdentityId: true,
  spaceId: true,
  botId: true,
  provider: true,
  workspaceId: true,
  userId: true,
} as const;

export const CHAT_ROUTE_ORIGIN = {
  ...DIRECT_CHAT_ORIGIN,
  groupMembershipId: true,
  conversationId: true,
} as const;

export type GroupChatOrigin = Pick<TakeoverConversation, keyof typeof CHAT_ROUTE_ORIGIN>;

/** The binding must still point to the same bot, Space and installation after a relink. */
export function findDirectChatIdentity(
  db: Pick<Prisma.TransactionClient, "messagingIdentity">,
  origin: DirectChatOrigin,
) {
  if (!origin.directIdentityId) return null;
  return db.messagingIdentity.findFirst({
    where: {
      id: origin.directIdentityId,
      spaceId: origin.spaceId,
      botId: origin.botId,
      provider: origin.provider,
      installationId: origin.workspaceId === origin.spaceId ? null : origin.workspaceId,
      dmThreadId: { not: null },
    },
  });
}

export async function currentDirectChatRoute(
  tx: Prisma.TransactionClient,
  conversation: DirectChatOrigin,
  providers?: readonly string[],
) {
  const identity = await findDirectChatIdentity(tx, conversation);
  if (!identity || (providers && !providers.includes(identity.provider))) return null;
  const bot = await tx.bot.findFirst({
    where: { id: conversation.botId, spaceId: conversation.spaceId, archivedAt: null },
    select: { userId: true, space: { select: { organizationId: true } } },
  });
  if (!bot) return null;
  const userId = messagingIdentityUsesOrganizationTools(identity) ? identity.userId : bot.userId;
  if (userId !== conversation.userId || (await accountDeactivated(tx, userId))) return null;
  const connection = await activeMessagingConnection(tx, identity, identity.provider);
  if (!connection) return null;
  return {
    provider: identity.provider,
    identityId: identity.id,
    organizationId: bot.space.organizationId,
    botOwner: bot.userId,
    connection,
  };
}

async function activeMessagingConnection(
  tx: Prisma.TransactionClient,
  identity: { installationId: string | null; provider: string; spaceId: string },
  staticConnectionId: string,
) {
  if (!identity.installationId) return { id: staticConnectionId };
  const installation = await tx.messagingInstallation.findFirst({
    where: {
      id: identity.installationId,
      provider: identity.provider,
      spaceId: identity.spaceId,
      status: "active",
      user: { deactivatedAt: null },
      OR: [{ connectionRef: { not: null } }, { ciphertext: { not: null } }],
    },
    select: { id: true, userId: true },
  });
  return installation ? { id: installation.id, ownerUserId: installation.userId } : null;
}

/** Resolve the original approved membership, even when a different bot answered. */
export async function currentGroupChatRoute(
  tx: Prisma.TransactionClient,
  conversation: GroupChatOrigin,
) {
  if (!conversation.groupMembershipId) return null;
  const member = await tx.messagingChannelMember.findFirst({
    where: {
      id: conversation.groupMembershipId,
      status: "approved",
      channel: { provider: conversation.provider, threadId: conversation.conversationId },
    },
    include: { channel: { select: { id: true, name: true, threadId: true } } },
  });
  if (!member?.identityId) return null;
  const identity = await tx.messagingIdentity.findFirst({
    where: {
      id: member.identityId,
      address: member.address,
      provider: conversation.provider,
      botId: conversation.botId,
      spaceId: conversation.spaceId,
      userId: conversation.userId,
      installationId:
        conversation.workspaceId === conversation.spaceId ? null : conversation.workspaceId,
      trustLevel: "VERIFIED_MEMBER",
    },
  });
  if (!identity || (await accountDeactivated(tx, conversation.userId))) return null;
  const bot = await tx.bot.findFirst({
    where: { id: conversation.botId, spaceId: conversation.spaceId, archivedAt: null },
    select: { userId: true, space: { select: { organizationId: true } } },
  });
  if (!bot) return null;
  const connection = await activeMessagingConnection(tx, identity, member.channel.id);
  if (!connection) return null;
  return {
    provider: identity.provider,
    organizationId: bot.space.organizationId,
    botOwner: bot.userId,
    connection: identity.installationId
      ? connection
      : { ...connection, ownerUserId: identity.userId ?? undefined },
    identity,
    channel: member.channel,
    groupChannelId: member.channel.id,
  };
}

type TeamChatConversation = DirectChatOrigin & Pick<TakeoverConversation, "conversationId">;

export interface TeamChatResumeRoutes {
  installedProvider?: string;
  staticBotId?: string;
  staticProviders: readonly string[];
  directProviders?: readonly string[];
}

type ChannelExecutionRoute = {
  provider: string;
  organizationId: string;
  botOwner: string;
  connection: { id: string; ownerUserId?: string };
  identityId?: string;
  groupChannelId?: string;
};

/** Recheck a stored conversation's active binding. Operator actions also restrict it to their configured routes. */
export async function currentTeamChatRoute(
  tx: Prisma.TransactionClient,
  conversation: TeamChatConversation,
  routes?: TeamChatResumeRoutes,
): Promise<ChannelExecutionRoute | null> {
  const route = messagingThreadRoute(conversation.conversationId);
  if (!route?.address) return null;
  const scope = { spaceId: conversation.spaceId, userId: conversation.userId };
  const bot = await tx.bot.findFirst({
    where: { ...scope, id: conversation.botId, archivedAt: null },
    select: { userId: true, space: { select: { organizationId: true } } },
  });
  if (!bot) return null;
  const channel = {
    provider: route.provider,
    organizationId: bot.space.organizationId,
    botOwner: bot.userId,
  };
  if (!route.installationId) {
    return !routes ||
      (routes.staticBotId === conversation.botId && routes.staticProviders.includes(route.provider))
      ? { ...channel, connection: { id: route.provider } }
      : null;
  }
  if (routes && route.provider !== routes.installedProvider) return null;
  const installation = await tx.messagingInstallation.findFirst({
    where: {
      ...scope,
      id: route.installationId,
      provider: route.provider,
      workspaceId: conversation.workspaceId,
      botId: conversation.botId,
      status: "active",
      OR: [{ connectionRef: { not: null } }, { ciphertext: { not: null } }],
    },
    select: { id: true, userId: true },
  });
  return installation
    ? { ...channel, connection: { id: installation.id, ownerUserId: installation.userId } }
    : null;
}

/** Call only for conversations already scoped to the operator's Space. */
export async function operatorConversationChannel(
  db: Prisma.TransactionClient,
  conversation: GroupChatOrigin,
  routes: TeamChatResumeRoutes,
): Promise<ChannelExecutionRoute | null> {
  if (conversation.directIdentityId)
    return currentDirectChatRoute(db, conversation, routes.directProviders);
  if (!conversation.groupMembershipId) return currentTeamChatRoute(db, conversation, routes);
  const group = await currentGroupChatRoute(db, conversation);
  if (!group) return null;
  return (
    group.identity.installationId
      ? group.provider === routes.installedProvider
      : routes.staticProviders.includes(group.provider)
  )
    ? group
    : null;
}

export async function conversationReplyConnection(
  db: Prisma.TransactionClient,
  conversation: GroupChatOrigin,
  routes: TeamChatResumeRoutes,
) {
  const route = await operatorConversationChannel(db, conversation, routes);
  if (!route) return null;
  const member = await db.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: conversation.spaceId, userId: route.botOwner } },
    select: { id: true },
  });
  if (!member) return null;
  return {
    provider: route.provider,
    identityId: route.identityId,
    groupChannelId: route.groupChannelId,
    resource: {
      type: "connection",
      organizationId: route.organizationId,
      spaceId: conversation.spaceId,
      ...route.connection,
    },
  };
}

/** The operator may hand off, but the connection's execution identity must still be allowed to run. */
export async function agentCanUseChannel(
  tx: Prisma.TransactionClient,
  conversation: Pick<TakeoverConversation, "userId" | "spaceId" | "botId">,
  organizationId: string,
  resource: { botOwner: string; connection: { id: string; ownerUserId?: string } },
): Promise<boolean> {
  const subject = await resolveAuthorizationContext(tx, {
    userId: conversation.userId,
    workspaceId: conversation.spaceId,
    organizationId,
  });
  if (!subject) return false;
  const scope = { organizationId, spaceId: conversation.spaceId };
  return (
    evaluateAuthorization(subject, {
      action: "bot:run",
      resource: { ...scope, type: "bot", id: conversation.botId, ownerUserId: resource.botOwner },
    }).allowed &&
    evaluateAuthorization(subject, {
      action: "connection:use",
      resource: { ...scope, type: "connection", ...resource.connection },
    }).allowed
  );
}

/** Other messages answered in this team-chat turn, when the original batch is known. */
function teamChatBatchMessageIds(batchContext: string | null): string[] | null {
  if (!batchContext) return [];
  try {
    const ids = (JSON.parse(batchContext) as { messageIds?: unknown } | null)?.messageIds;
    return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? ids : null;
  } catch {
    return null;
  }
}

/**
 * Verify the original linked sender in a DM, or every sender in a team-chat turn, before
 * applying the account's own tool policy to a run in an external conversation.
 */
export async function externalMessagingRunFromOwner(
  prisma: PrismaClient,
  input: {
    externalConversationId: string;
    sourceClientNonce: string | null | undefined;
    sourceMessageId?: string | null;
    userId?: string;
  },
): Promise<boolean> {
  const conversation = await prisma.externalConversation.findUnique({
    where: { id: input.externalConversationId },
    select: CHAT_ROUTE_ORIGIN,
  });
  if (!conversation) return false;
  if (conversation.groupMembershipId) return false;
  if (conversation.directIdentityId) {
    if (!input.sourceMessageId || conversation.userId !== input.userId) return false;
    const [identity, message] = await Promise.all([
      findDirectChatIdentity(prisma, conversation),
      prisma.externalMessage.findUnique({
        where: { threadMessageId: input.sourceMessageId },
        select: { externalConversationId: true, senderId: true, senderIsBot: true },
      }),
    ]);
    return Boolean(
      identity &&
        messagingIdentityUsesOrganizationTools(identity) &&
        identity.userId === input.userId &&
        message &&
        !message.senderIsBot &&
        message.externalConversationId === conversation.id &&
        message.senderId === identity.id,
    );
  }
  const prefix = teamChatRunClientNonce(conversation.provider, "");
  if (!input.sourceClientNonce?.startsWith(prefix)) return false;
  const waking = await prisma.externalMessage.findUnique({
    where: {
      externalConversationId_providerEventId: {
        externalConversationId: input.externalConversationId,
        providerEventId: input.sourceClientNonce.slice(prefix.length),
      },
    },
    select: { id: true, senderId: true, senderIsBot: true, batchContext: true },
  });
  if (!waking) return false;
  const batchIds = teamChatBatchMessageIds(waking.batchContext)?.filter((id) => id !== waking.id);
  if (!batchIds) return false;
  const batch = batchIds.length
    ? await prisma.externalMessage.findMany({
        where: { id: { in: batchIds }, externalConversationId: input.externalConversationId },
        select: { senderId: true, senderIsBot: true },
      })
    : [];
  if (batch.length !== batchIds.length) return false;
  const senders = [waking, ...batch];
  if (senders.some((sender) => sender.senderIsBot)) return false;
  const addresses = [...new Set(senders.map((sender) => sender.senderId))];
  const [installation, identities] = await Promise.all([
    prisma.messagingInstallation.findUnique({
      where: {
        provider_workspaceId: {
          provider: conversation.provider,
          workspaceId: conversation.workspaceId,
        },
      },
      select: { ownerAddress: true, userId: true, botId: true },
    }),
    prisma.messagingIdentity.findMany({
      where: {
        provider: conversation.provider,
        address: { in: addresses },
        userId: conversation.userId,
      },
      select: { address: true },
    }),
  ]);
  const owner = new Set(identities.map((identity) => identity.address));
  if (
    installation?.ownerAddress &&
    installation.userId === conversation.userId &&
    installation.botId === conversation.botId
  )
    owner.add(installation.ownerAddress);
  return addresses.every((address) => owner.has(address));
}
