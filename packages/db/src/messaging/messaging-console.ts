import type { Actor, MessagingConversationList, MessagingStats } from "@ella/contracts";
import { WIDGET_CONNECTION_PROVIDER } from "@ella/contracts";
import {
  ClientError,
  evaluateAuthorization,
  isConversationTakeoverStatus,
  takeoverPausesAgent,
  truncatePlainText,
} from "@ella/core";
import { messageReplyPreview } from "@ella/core/message-quote";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { storedMessageBlocks } from "../threads/message-blocks.js";
import type { TeamChatResumeRoutes } from "./messaging-conversation-channel.js";
import {
  CHAT_ROUTE_ORIGIN,
  conversationReplyConnection,
} from "./messaging-conversation-channel.js";

const WINDOW_DAYS = 7;
const RESPONSE_SAMPLE_MESSAGES = 500;
const CONVERSATION_PAGE_SIZE = 50;
const REPLY_PREVIEW_CHARS = 240;

async function routedReplyPreview(
  prisma: PrismaClient,
  conversationId: string,
  externalMessageId: string,
) {
  const message = await prisma.message.findFirst({
    where: {
      thread: { externalConversationId: conversationId },
      externalTranscriptFor: { id: externalMessageId, externalConversationId: conversationId },
    },
    select: { id: true, blocks: true },
  });
  return message ? messageReplyPreview(storedMessageBlocks(message), "user").text : undefined;
}

/**
 * The console reads behind the hand-over workbench and the week's message stats. Both require
 * `conversation:read` in the Space, so an outsider never learns which conversations exist; every
 * row is scoped by the caller's Space and lists names, not platform addresses.
 */
export function createMessagingConsole(prisma: PrismaClient, teamRoutes?: TeamChatResumeRoutes) {
  async function requireAccess(
    db: Prisma.TransactionClient,
    actor: Actor,
    action: "conversation:read" | "conversation:manage",
  ) {
    const space = await db.space.findUnique({
      where: { id: actor.spaceId },
      select: { organizationId: true },
    });
    const subject = space
      ? await resolveAuthorizationContext(db, {
          userId: actor.userId,
          workspaceId: actor.spaceId,
          organizationId: space.organizationId,
        })
      : null;
    if (space && subject) {
      const resource = {
        type: "space" as const,
        id: actor.spaceId,
        organizationId: space.organizationId,
        spaceId: actor.spaceId,
      };
      if (evaluateAuthorization(subject, { action, resource }).allowed) {
        return {
          subject,
          organizationId: space.organizationId,
          canManage:
            action === "conversation:manage" ||
            evaluateAuthorization(subject, { action: "conversation:manage", resource }).allowed,
        };
      }
    }
    throw new ClientError(
      "FORBIDDEN",
      action === "conversation:read"
        ? "You cannot read conversations."
        : "You cannot manage conversations.",
      "CONVERSATION_FORBIDDEN",
    );
  }
  const requireRead = (actor: Actor) => requireAccess(prisma, actor, "conversation:read");

  return {
    requireRead,
    requireManage: (db: Prisma.TransactionClient, actor: Actor) =>
      requireAccess(db, actor, "conversation:manage"),
    async list(actor: Actor, conversationId?: string): Promise<MessagingConversationList> {
      const { subject, organizationId } = await requireRead(actor);
      const rows = await prisma.externalConversation.findMany({
        where: { spaceId: actor.spaceId, id: conversationId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: CONVERSATION_PAGE_SIZE,
        select: {
          ...CHAT_ROUTE_ORIGIN,
          displayName: true,
          takeoverStatus: true,
          takeoverUserId: true,
          takeoverExpiresAt: true,
          bot: { select: { name: true } },
          messages: {
            select: { id: true, createdAt: true, content: true, senderIsBot: true },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
          },
        },
      });
      return {
        conversations: await Promise.all(
          rows.map(async (row) => {
            const isWidget = row.provider === WIDGET_CONNECTION_PROVIDER;
            const resource = {
              type: "conversation" as const,
              id: row.id,
              organizationId,
              spaceId: actor.spaceId,
            };
            const held = takeoverPausesAgent(row);
            const canOperate = evaluateAuthorization(subject, {
              action: "conversation:takeover",
              resource,
            }).allowed;
            const isOperator = row.takeoverUserId === actor.userId && held && canOperate;
            const canRelease =
              held &&
              evaluateAuthorization(subject, { action: "conversation:release", resource })
                .allowed &&
              (row.takeoverUserId === null ||
                row.takeoverUserId === actor.userId ||
                evaluateAuthorization(subject, { action: "conversation:manage", resource })
                  .allowed);
            const latest = row.messages[0];
            const team =
              isOperator && !isWidget && teamRoutes
                ? await runAsSystem("read the authorized team-chat reply connection", () =>
                    conversationReplyConnection(prisma, row, teamRoutes),
                  )
                : null;
            const canUseTeamConnection =
              team &&
              evaluateAuthorization(subject, {
                action: "connection:use",
                resource: team.resource,
              }).allowed;
            const inbound =
              canUseTeamConnection && latest?.senderIsBot
                ? await prisma.externalMessage.findFirst({
                    where: { externalConversationId: row.id, senderIsBot: false },
                    select: { id: true, content: true },
                    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  })
                : latest;
            const canReply = isOperator && (isWidget || Boolean(canUseTeamConnection && inbound));
            const preview =
              canReply && inbound
                ? row.directIdentityId || row.groupMembershipId
                  ? await routedReplyPreview(prisma, row.id, inbound.id)
                  : inbound.content
                : undefined;
            return {
              id: row.id,
              provider: row.provider,
              name: row.displayName,
              botId: row.botId,
              botName: row.bot.name,
              takeoverStatus: isConversationTakeoverStatus(row.takeoverStatus)
                ? row.takeoverStatus
                : "bot_active",
              takeoverExpiresAt: row.takeoverExpiresAt?.toISOString() ?? null,
              lastMessageAt: latest?.createdAt.toISOString() ?? null,
              canTakeOver: canOperate && !held && row.takeoverStatus !== "closed",
              canTransfer:
                held &&
                row.takeoverUserId !== null &&
                evaluateAuthorization(subject, { action: "conversation:transfer", resource })
                  .allowed,
              canRelease,
              canReply,
              ...(canReply && inbound
                ? {
                    ...(preview !== undefined
                      ? { lastMessagePreview: truncatePlainText(preview, REPLY_PREVIEW_CHARS) }
                      : {}),
                    ...(!isWidget ? { replyToMessageId: inbound.id } : {}),
                  }
                : {}),
            };
          }),
        ),
      };
    },

    async stats(actor: Actor): Promise<MessagingStats> {
      await requireRead(actor);
      const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
      const window = {
        externalConversation: { spaceId: actor.spaceId },
        createdAt: { gte: since },
      };
      const [inbound, outbound, recent] = await Promise.all([
        prisma.externalMessage.count({ where: { ...window, senderIsBot: false } }),
        prisma.externalMessage.count({ where: { ...window, senderIsBot: true } }),
        prisma.externalMessage.findMany({
          where: window,
          select: { externalConversationId: true, createdAt: true, senderIsBot: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: RESPONSE_SAMPLE_MESSAGES,
        }),
      ]);
      // Pair each reply with the message it answers, newest sample walked oldest-first. A reply
      // without a preceding inbound in the sample is a proactive message, not a response time.
      const waitingSince = new Map<string, Date>();
      const gaps: number[] = [];
      for (const message of [...recent].reverse()) {
        if (!message.senderIsBot) {
          waitingSince.set(message.externalConversationId, message.createdAt);
          continue;
        }
        const inboundAt = waitingSince.get(message.externalConversationId);
        if (!inboundAt) continue;
        gaps.push((message.createdAt.getTime() - inboundAt.getTime()) / 1000);
        waitingSince.delete(message.externalConversationId);
      }
      const average =
        gaps.length === 0 ? null : gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
      return {
        windowDays: WINDOW_DAYS,
        inbound,
        outbound,
        averageResponseSeconds: average === null ? null : Math.round(average),
      };
    },
  };
}
