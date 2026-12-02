import type { Actor, MessagingConversationList, MessagingStats } from "@ella/contracts";
import { WIDGET_CONNECTION_PROVIDER } from "@ella/contracts";
import {
  ClientError,
  evaluateAuthorization,
  isConversationTakeoverStatus,
  takeoverPausesAgent,
  truncatePlainText,
} from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { PrismaClient } from "../database/client.js";

const WINDOW_DAYS = 7;
const RESPONSE_SAMPLE_MESSAGES = 500;
const CONVERSATION_PAGE_SIZE = 50;
const REPLY_PREVIEW_CHARS = 240;

/**
 * The console reads behind the hand-over workbench and the week's message stats. Both require
 * `conversation:read` in the Space, so an outsider never learns which conversations exist; every
 * row is scoped by the caller's Space and lists names, not platform addresses.
 */
export function createMessagingConsole(prisma: PrismaClient) {
  async function requireRead(actor: Actor) {
    const space = await prisma.space.findUnique({
      where: { id: actor.spaceId },
      select: { organizationId: true },
    });
    const subject = space
      ? await resolveAuthorizationContext(prisma, {
          userId: actor.userId,
          workspaceId: actor.spaceId,
          organizationId: space.organizationId,
        })
      : null;
    const allowed =
      space !== null &&
      subject !== null &&
      evaluateAuthorization(subject, {
        action: "conversation:read",
        resource: {
          type: "space",
          id: actor.spaceId,
          organizationId: space.organizationId,
          spaceId: actor.spaceId,
        },
      }).allowed;
    if (!allowed) {
      throw new ClientError(
        "FORBIDDEN",
        "You cannot read conversations.",
        "CONVERSATION_FORBIDDEN",
      );
    }
    return { subject, organizationId: space.organizationId };
  }

  return {
    requireRead,
    async list(actor: Actor): Promise<MessagingConversationList> {
      const { subject, organizationId } = await requireRead(actor);
      const rows = await prisma.externalConversation.findMany({
        where: { spaceId: actor.spaceId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: CONVERSATION_PAGE_SIZE,
        select: {
          id: true,
          provider: true,
          displayName: true,
          botId: true,
          takeoverStatus: true,
          takeoverUserId: true,
          takeoverExpiresAt: true,
          bot: { select: { name: true } },
          messages: {
            select: { createdAt: true, content: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      });
      return {
        conversations: rows.map((row) => {
          const canReply =
            row.provider === WIDGET_CONNECTION_PROVIDER &&
            row.takeoverUserId === actor.userId &&
            takeoverPausesAgent(row) &&
            evaluateAuthorization(subject, {
              action: "conversation:takeover",
              resource: {
                type: "conversation",
                id: row.id,
                organizationId,
                spaceId: actor.spaceId,
              },
            }).allowed;
          const latest = row.messages[0];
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
            canReply,
            ...(canReply && latest
              ? { lastMessagePreview: truncatePlainText(latest.content, REPLY_PREVIEW_CHARS) }
              : {}),
          };
        }),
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
