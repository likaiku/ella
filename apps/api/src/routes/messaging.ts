import { randomUUID } from "node:crypto";
import { MessagingInstallRefusedError } from "@ella/adapter-kit";
import {
  cancelQueuedTeamReplies,
  createFailedDeliveries,
  createWidgetConnections,
  resolveMessagingThreadId,
  splitOutboundBody,
  wakeRun,
} from "@ella/adapters";
import type { Actor, ConversationTakeover } from "@ella/contracts";
import { TAKEOVER_RELEASE_NONCE_PREFIX } from "@ella/contracts";
import { ClientError, displayName } from "@ella/core";
import type { ConversationTakeoverService, PrismaClient } from "@ella/db";
import {
  createChannelRoutingPolicies,
  createConversationTakeover,
  createMessagingConsole,
  crossSpaceCommunicationAllowed,
  formatMessagingLinkCode,
  issueMessagingLinkCode,
  isUniqueViolation,
  runAsSystem,
  spaceIsShared,
} from "@ella/db";
import { bestEffort } from "@ella/logging";
import { ORPCError } from "@orpc/server";
import { cancelThreadRuns, finishThreadStop } from "../threads/thread-stop.js";
import type { RouterContext } from "./context.js";

export function messagingRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  // A widget is a channel of its own: it needs no configured chat platform and holds no credential.
  const widgetConnections = createWidgetConnections({ prisma: deps.prisma });
  const routingPolicies = createChannelRoutingPolicies(deps.prisma);
  const delivery = deps.messagingDelivery;
  const conversationTakeover = createConversationTakeover(deps.prisma, {
    teamChatResume: deps.teamChatResume ?? { staticProviders: [], directProviders: [] },
    prepareTeamReply: delivery
      ? async (tx, reply) => {
          const destination = reply.groupChannelId
            ? {
                kind: "group",
                identityId: null,
                threadId: reply.channel,
                groupConversationId: reply.conversationId,
              }
            : reply.identityId
              ? {
                  kind: "dm",
                  identityId: reply.identityId,
                  directConversationId: reply.conversationId,
                }
              : {
                  kind: "team",
                  identityId: null,
                  threadId: resolveMessagingThreadId(reply.channel, reply.replyThreadId),
                };
          await delivery.recordIn(
            tx,
            destination,
            splitOutboundBody(reply.provider, reply.content).map((body, index) => ({
              idempotencyKey: `operator-reply:${reply.messageId}:${index}`,
              ...destination,
              body,
              sourceMessageId: reply.messageId,
            })),
          );
          return () => delivery.send([destination]);
        }
      : undefined,
    async prepareTakeover(tx, actor, conversation) {
      if (delivery) {
        if (conversation.directIdentityId || conversation.groupMembershipId)
          await delivery.cancelQueuedManagedReplies(tx, conversation);
        else await cancelQueuedTeamReplies(tx, conversation, deps.jobs);
      }
      const thread = await tx.thread.findFirst({
        where: { externalConversationId: conversation.id, spaceId: actor.spaceId },
        select: { id: true },
      });
      if (!thread) return;
      const stopped = await cancelThreadRuns(actor, {
        kind: "external",
        threadId: thread.id,
      })(tx);
      if (!stopped.runIds.length) return;
      return async () => {
        await bestEffort(
          "finish cancelling runs after conversation takeover",
          finishThreadStop(deps, actor, stopped),
        );
      };
    },
  });
  const messagingConsole = createMessagingConsole(
    deps.prisma,
    delivery ? deps.teamChatResume : undefined,
  );
  // A send again starts in this process after the retry and its backup are recorded.
  const failedDeliveries = () => {
    if (!delivery) return undefined;
    return createFailedDeliveries({
      prisma: deps.prisma,
      jobs: deps.jobs,
      send: (lanes) => delivery.send(lanes),
    });
  };
  return {
    messaging: {
      installations: {
        list: authed.messaging.installations.list.handler(async ({ context }) => {
          if (!deps.messagingInstallations)
            return { available: false, installations: [], personalLinkAvailable: false };
          const [installations, personalLinkAvailable] = await Promise.all([
            deps.messagingInstallations.list(context.actor),
            deps.messagingInstallations.canLinkPersonalMessages(context.actor),
          ]);
          return { available: true, installations, personalLinkAvailable };
        }),
        start: authed.messaging.installations.start.handler(async ({ context, input }) => {
          if (!deps.messagingInstallations) throw new ORPCError("BAD_REQUEST");
          return { url: await deps.messagingInstallations.start(context.actor, input.botId) };
        }),
        complete: authed.messaging.installations.complete.handler(async ({ context, input }) => {
          if (!deps.messagingInstallations) throw new ORPCError("BAD_REQUEST");
          try {
            await deps.messagingInstallations.complete(context.actor, input.state, input.code);
          } catch (error) {
            if (error instanceof MessagingInstallRefusedError)
              throw new ClientError("BAD_REQUEST", "Bad Request");
            throw error;
          }
          return { ok: true as const };
        }),
        remove: authed.messaging.installations.remove.handler(async ({ context, input }) => {
          if (!deps.messagingInstallations) throw new ORPCError("BAD_REQUEST");
          await deps.messagingInstallations.remove(context.actor, input.id);
          return { ok: true as const };
        }),
        setStatus: authed.messaging.installations.setStatus.handler(async ({ context, input }) => {
          if (!deps.messagingInstallations) throw new ORPCError("BAD_REQUEST");
          return deps.messagingInstallations.setStatus(context.actor, input.id, input.status);
        }),
        checkHealth: authed.messaging.installations.checkHealth.handler(
          async ({ context, input }) => {
            const installations = deps.messagingInstallations;
            const verifyConnection = deps.messaging?.verifyConnection;
            if (!installations || !verifyConnection) throw new ORPCError("BAD_REQUEST");
            return installations.checkHealth(
              context.actor,
              input.id,
              (adapterContext) =>
                verifyConnection(installations.provider.provider, adapterContext, input.id),
              context.signal,
            );
          },
        ),
        widget: {
          get: authed.messaging.installations.widget.get.handler(async ({ context, input }) =>
            widgetConnections.get({
              userId: context.actor.userId,
              spaceId: context.actor.spaceId,
              botId: input.botId,
            }),
          ),
          set: authed.messaging.installations.widget.set.handler(async ({ context, input }) =>
            widgetConnections.save({
              userId: context.actor.userId,
              spaceId: context.actor.spaceId,
              botId: input.botId,
              origins: input.origins,
            }),
          ),
        },
      },
      deliveries: {
        list: authed.messaging.deliveries.list.handler(async ({ context }) => {
          const deliveries = failedDeliveries();
          if (!deliveries) return { failed: [], unconfirmed: [] };
          const { canManage } = await messagingConsole.requireRead(context.actor);
          const scope = { spaceId: context.actor.spaceId };
          const [failed, unconfirmed] = await Promise.all([
            deliveries.list(scope),
            deliveries.listUnconfirmed(scope),
          ]);
          return {
            failed: failed.map((row) => ({ ...row, canRetry: canManage && row.canRetry === true })),
            unconfirmed,
          };
        }),
        resend: authed.messaging.deliveries.resend.handler(async ({ context, input }) => {
          const deliveries = failedDeliveries();
          if (!deliveries) throw new ClientError("NOT_FOUND", "Message not found.");
          await deliveries.resend({ spaceId: context.actor.spaceId, id: input.id }, async (tx) => {
            await messagingConsole.requireManage(tx, context.actor);
            return context.actor.userId;
          });
          return { ok: true as const };
        }),
      },
      conversations: {
        list: authed.messaging.conversations.list.handler(async ({ context, input }) =>
          messagingConsole.list(context.actor, input?.conversationId),
        ),
        takeover: authed.messaging.conversations.takeover.handler(async ({ context, input }) =>
          conversationTakeover.takeover(context.actor, input.conversationId, input.reasonCode),
        ),
        transferOptions: authed.messaging.conversations.transferOptions.handler(
          async ({ context, input }) =>
            conversationTakeover.transferOptions(context.actor, input.conversationId),
        ),
        transfer: authed.messaging.conversations.transfer.handler(async ({ context, input }) =>
          conversationTakeover.transfer(context.actor, input),
        ),
        reply: authed.messaging.conversations.reply.handler(async ({ context, input }) => {
          const { messageId, threadId, eventSeq } = await conversationTakeover.reply(
            context.actor,
            input,
          );
          if (eventSeq !== null) await deps.events.notify(threadId, eventSeq);
          return { messageId };
        }),
        release: authed.messaging.conversations.release.handler(async ({ context, input }) =>
          releaseConversation(
            deps,
            conversationTakeover,
            context.actor,
            input.conversationId,
            input.summary,
          ),
        ),
      },
      stats: authed.messaging.stats.handler(async ({ context }) =>
        messagingConsole.stats(context.actor),
      ),
      routing: {
        failures: authed.messaging.routing.failures.handler(async ({ context, input }) =>
          routingPolicies.failures(context.actor, input),
        ),
        list: authed.messaging.routing.list.handler(async ({ context }) =>
          routingPolicies.list(context.actor),
        ),
        save: authed.messaging.routing.save.handler(async ({ context, input }) =>
          routingPolicies.save(context.actor, input),
        ),
        history: authed.messaging.routing.history.handler(async ({ context, input }) =>
          routingPolicies.history(context.actor, input.policyId),
        ),
      },
      status: authed.messaging.status.handler(async ({ context }) => {
        const identities = await acrossChatIdentities(() =>
          deps.prisma.messagingIdentity.findMany({
            where: { userId: context.actor.userId },
            orderBy: { createdAt: "asc" },
          }),
        );
        return {
          // The web chat remains available when no external messaging platform is configured.
          enabled: true,
          providers: deps.messaging?.providers ?? [],
          addresses:
            (await deps.messaging?.resolveAddresses?.(context.signal)) ??
            deps.messaging?.addresses ??
            {},
          openSignup: deps.messaging?.openSignup ?? false,
          identities: await Promise.all(
            identities.map((identity) => messagingIdentityDto(deps.prisma, identity)),
          ),
        };
      }),
      link: {
        start: authed.messaging.link.start.handler(async ({ context, input }) => {
          // Any of the user's bots, so a workspace's DMs link from whichever space is open.
          const bot = await runAsSystem("find a bot to link a chat app", () =>
            deps.prisma.bot.findFirst({
              where: {
                id: input.botId,
                userId: context.actor.userId,
                archivedAt: null,
                space: { memberships: { some: { userId: context.actor.userId } } },
              },
              select: { id: true, spaceId: true },
            }),
          );
          if (!bot) throw new ORPCError("NOT_FOUND");
          // One chat identity per bot: delivery mirrors a bot's replies to
          // exactly one conversation.
          // The bot may live in another space, so look across them.
          const linked = await acrossChatIdentities(() =>
            deps.prisma.messagingIdentity.findUnique({
              where: { botId: bot.id },
              select: { id: true },
            }),
          );
          if (linked) {
            throw new ORPCError("BAD_REQUEST", {
              message: "That bot is already linked to a chat app; unlink it first.",
            });
          }
          const issued = await issueMessagingLinkCode(
            deps.prisma,
            {
              userId: context.actor.userId,
              spaceId: bot.spaceId,
              botId: bot.id,
            },
            { signal: context.signal },
          );
          const shared = await spaceIsShared(deps.prisma, bot.spaceId);
          return {
            code: formatMessagingLinkCode(issued.code),
            expiresAt: issued.expiresAt.toISOString(),
            ...(shared ? { shared } : {}),
          };
        }),
      },
      identities: {
        setBot: authed.messaging.identities.setBot.handler(async ({ context, input }) => {
          const identity = await acrossChatIdentities(() =>
            deps.prisma.messagingIdentity.findFirst({
              where: { id: input.identityId, userId: context.actor.userId },
            }),
          );
          if (!identity) throw new ORPCError("NOT_FOUND");
          // A workspace install delivers DMs only into its own space, so moving
          // the link elsewhere would silently drop them.
          if (identity.installationId && identity.spaceId !== context.actor.spaceId) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Pick a bot in the space this Slack workspace is connected to.",
            });
          }
          const bot = await deps.prisma.bot.findFirst({
            where: {
              id: input.botId,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              archivedAt: null,
            },
            select: { id: true },
          });
          if (!bot) throw new ORPCError("NOT_FOUND");
          try {
            const updated = await acrossChatIdentities(() =>
              deps.prisma.messagingIdentity.update({
                where: { id: identity.id },
                // The identity must live in the bot's space: runs resolve
                // credentials, memory, and approval rules from run.spaceId.
                data: { botId: bot.id, spaceId: context.actor.spaceId },
              }),
            );
            return messagingIdentityDto(deps.prisma, updated);
          } catch (error) {
            // botId is unique: the target bot is already linked elsewhere.
            if (isUniqueViolation(error)) {
              throw new ClientError("BAD_REQUEST", "That bot is already linked to a chat app.");
            }
            throw error;
          }
        }),
        unlink: authed.messaging.identities.unlink.handler(async ({ context, input }) => {
          const { count } = await acrossChatIdentities(() =>
            deps.prisma.messagingIdentity.deleteMany({
              where: { id: input.identityId, userId: context.actor.userId },
            }),
          );
          if (count === 0) throw new ORPCError("NOT_FOUND");
          return { ok: true as const };
        }),
      },
      channels: {
        list: authed.messaging.channels.list.handler(async ({ context }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          if (identities.length === 0) return [];
          const memberships = await deps.prisma.messagingChannelMember.findMany({
            where: { identityId: { in: identities.map((identity) => identity.id) } },
            include: { channel: { include: { members: ACTIVE_CHANNEL_MEMBERS } } },
            orderBy: { updatedAt: "desc" },
          });
          return memberships.map((membership) => messagingChannelDto(membership));
        }),
        respond: authed.messaging.channels.respond.handler(async ({ context, input }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          const membership = identities.length
            ? await deps.prisma.messagingChannelMember.findFirst({
                where: {
                  id: input.membershipId,
                  identityId: { in: identities.map((identity) => identity.id) },
                },
                include: { channel: { include: { members: ACTIVE_CHANNEL_MEMBERS } } },
              })
            : null;
          if (membership?.status !== "invited") {
            throw new ORPCError("NOT_FOUND");
          }
          const { count } = await deps.prisma.messagingChannelMember.updateMany({
            where: { id: membership.id, status: "invited" },
            data: { status: input.accept ? "approved" : "declined" },
          });
          if (count === 0) {
            // Lost a race with leave/sweep: approval must not resurrect a
            // departed member.
            throw new ORPCError("NOT_FOUND");
          }
          const updated = await deps.prisma.messagingChannelMember.findUniqueOrThrow({
            where: { id: membership.id },
            include: { channel: { include: { members: ACTIVE_CHANNEL_MEMBERS } } },
          });
          return messagingChannelDto(updated);
        }),
        leave: authed.messaging.channels.leave.handler(async ({ context, input }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          const membership = identities.length
            ? await deps.prisma.messagingChannelMember.findFirst({
                where: {
                  id: input.membershipId,
                  identityId: { in: identities.map((identity) => identity.id) },
                },
              })
            : null;
          if (!membership) throw new ORPCError("NOT_FOUND");
          await deps.prisma.messagingChannelMember.update({
            where: { id: membership.id },
            data: { status: "left" },
          });
          return { ok: true as const };
        }),
      },
      connections: {
        list: authed.messaging.connections.list.handler(async ({ context }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          if (identities.length === 0) return [];
          const botIds = identities.map((identity) => identity.botId);
          const connections = await deps.prisma.agentConnection.findMany({
            where: {
              OR: [{ requesterBotId: { in: botIds } }, { targetBotId: { in: botIds } }],
            },
            orderBy: { updatedAt: "desc" },
          });
          const myBotIds = new Set(botIds);
          return Promise.all(
            connections.map((connection) =>
              messagingConnectionDto(deps.prisma, myBotIds, connection),
            ),
          );
        }),
        respond: authed.messaging.connections.respond.handler(async ({ context, input }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          const myBotIds = new Set(identities.map((identity) => identity.botId));
          const connection = identities.length
            ? await deps.prisma.agentConnection.findFirst({
                where: {
                  id: input.connectionId,
                  targetBotId: { in: [...myBotIds] },
                  status: "pending",
                },
              })
            : null;
          if (!connection) throw new ORPCError("NOT_FOUND");
          const { updated, requesterToNotify } = await acrossChatIdentities(() =>
            deps.prisma.$transaction(async (tx) => {
              // The claim holds the connection row lock through commit, so a
              // revoke either beats it or waits — it can never interleave with
              // the confirmation write below.
              if (
                input.accept &&
                !(await crossSpaceCommunicationAllowed(
                  tx,
                  connection.requesterBotId,
                  connection.targetBotId,
                ))
              ) {
                throw new ORPCError("FORBIDDEN");
              }
              const { count } = await tx.agentConnection.updateMany({
                where: { id: connection.id, status: "pending" },
                data: { status: input.accept ? "approved" : "declined" },
              });
              if (count === 0) {
                // Lost a race with revoke: approval must never overwrite it.
                throw new ORPCError("NOT_FOUND");
              }
              const row = await tx.agentConnection.findUniqueOrThrow({
                where: { id: connection.id },
              });
              if (!input.accept) return { updated: row, requesterToNotify: null };
              // Parity with the text-command path: the requester hears about it.
              const requesterIdentity = await tx.messagingIdentity.findUnique({
                where: { botId: connection.requesterBotId },
              });
              if (!requesterIdentity) return { updated: row, requesterToNotify: null };
              const delivery = deps.messagingDelivery;
              if (!delivery) return { updated: row, requesterToNotify: null };
              // A re-approved pair starts a fresh cycle; the stale row would swallow the
              // new confirmation.
              await delivery.recordIn(
                tx,
                { identityId: requesterIdentity.id },
                [
                  {
                    idempotencyKey: `command:connected:${connection.id}`,
                    kind: "dm",
                    identityId: requesterIdentity.id,
                    body: "Your connection request was accepted. Your agents can now message each other.",
                  },
                ],
                { replace: true },
              );
              return { updated: row, requesterToNotify: requesterIdentity.id };
            }),
          );
          if (requesterToNotify)
            await deps.messagingDelivery?.send([{ identityId: requesterToNotify }]);
          return messagingConnectionDto(deps.prisma, myBotIds, updated);
        }),
        revoke: authed.messaging.connections.revoke.handler(async ({ context, input }) => {
          const identities = await messagingIdentitiesFor(deps.prisma, context.actor.userId);
          const botIds = identities.map((identity) => identity.botId);
          const connection = identities.length
            ? await deps.prisma.agentConnection.findFirst({
                where: {
                  id: input.connectionId,
                  OR: [{ requesterBotId: { in: botIds } }, { targetBotId: { in: botIds } }],
                },
              })
            : null;
          if (!connection) throw new ORPCError("NOT_FOUND");
          // Claim + invite cancel in one transaction. The status update holds
          // the connection row lock through commit, so a concurrent reconnect
          // (FOR UPDATE) waits until both the revoke and the invite delete
          // finish — otherwise it could reopen and create a fresh invite that
          // a post-commit deleteMany would then wipe while leaving the row
          // pending with no approval prompt.
          await acrossChatIdentities(() =>
            deps.prisma.$transaction(async (tx) => {
              const { count } = await tx.agentConnection.updateMany({
                where: { id: connection.id, status: connection.status },
                data: { status: "revoked" },
              });
              if (count === 0) throw new ORPCError("NOT_FOUND");
              // Cancel undelivered invites, including one a sender already claimed.
              // Connect-invite delivery holds this connection row FOR UPDATE through
              // the send, so revoke either waits until the DM is sent or deletes the
              // row before the send starts.
              await tx.messagingOutbound.deleteMany({
                where: {
                  idempotencyKey: `connect:${connection.requesterBotId}:${connection.targetBotId}`,
                  OR: [
                    { status: { in: ["pending", "retry"] } },
                    { status: "sent", providerHandle: null },
                  ],
                },
              });
            }),
          );
          return { ok: true as const };
        }),
      },
    },
  };
}

/**
 * Commit ownership, audit and the summary's turn together so a new takeover can see and cancel it.
 */
async function releaseConversation(
  deps: RouterContext["deps"],
  takeover: ConversationTakeoverService,
  actor: Actor,
  conversationId: string,
  summary?: string,
): Promise<ConversationTakeover> {
  if (!summary) return takeover.release(actor, conversationId);
  const conversation = await deps.prisma.externalConversation.findFirst({
    where: { id: conversationId, spaceId: actor.spaceId },
    select: {
      botId: true,
      userId: true,
      thread: { select: { id: true } },
    },
  });
  if (!conversation?.thread) return takeover.release(actor, conversationId, summary);
  let result: ConversationTakeover | undefined;
  const sent = await deps.events.sendUserMessage({
    spaceId: actor.spaceId,
    threadId: conversation.thread.id,
    botId: conversation.botId,
    userId: conversation.userId,
    blocks: [{ kind: "text", text: summary }],
    prompt: summary,
    trigger: "messaging",
    clientNonce: `${TAKEOVER_RELEASE_NONCE_PREFIX}${conversationId}:${randomUUID()}`,
    createRun: async (tx) => {
      result = await takeover.release(actor, conversationId, summary, tx);
      return true;
    },
  });
  if (!result) throw new Error("The conversation release was not committed with its summary.");
  if (sent.runId)
    await bestEffort("wake a released conversation's run", wakeRun(deps.jobs, sent.runId));
  return result;
}

const ACTIVE_CHANNEL_MEMBERS = {
  where: { status: { in: ["invited", "approved"] } },
  select: { id: true },
};

type MessagingIdentityRecord = {
  id: string;
  botId: string;
};

/** Every linked chat app counts: channels and connections span identities. */
async function messagingIdentitiesFor(
  prisma: PrismaClient,
  userId: string,
): Promise<MessagingIdentityRecord[]> {
  return acrossChatIdentities(() =>
    prisma.messagingIdentity.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, botId: true },
    }),
  );
}

/**
 * Chat identities belong to the account, linked to bots in any of its Spaces, and an
 * agent connection joins two accounts' bots. Every query run through this names the
 * actor's own identities or bots, or a peer the actor is connected to.
 */
function acrossChatIdentities<T>(fn: () => Promise<T>): Promise<T> {
  return runAsSystem("the account's chat identities and agent connections across Spaces", fn);
}

async function messagingIdentityDto(
  prisma: PrismaClient,
  identity: { id: string; provider: string; address: string; botId: string },
) {
  const bot = await acrossChatIdentities(() =>
    prisma.bot.findUnique({
      where: { id: identity.botId },
      select: { name: true },
    }),
  );
  return {
    id: identity.id,
    provider: identity.provider,
    address: identity.address,
    botId: identity.botId,
    botName: bot?.name ?? "",
  };
}

function messagingChannelDto(membership: {
  id: string;
  channelId: string;
  // Never null here: every membership reaching this DTO was matched by one of
  // the caller's identity ids.
  identityId: string | null;
  status: string;
  channel: { provider: string; name: string | null; members: Array<{ id: string }> };
}) {
  return {
    id: membership.id,
    channelId: membership.channelId,
    identityId: membership.identityId!,
    provider: membership.channel.provider,
    name: membership.channel.name,
    status: membership.status as "invited" | "approved" | "declined" | "left",
    memberCount: membership.channel.members.length,
  };
}

async function messagingConnectionDto(
  prisma: PrismaClient,
  myBotIds: ReadonlySet<string>,
  connection: {
    id: string;
    requesterBotId: string;
    targetBotId: string;
    status: string;
  },
) {
  const incoming = myBotIds.has(connection.targetBotId);
  const botId = incoming ? connection.targetBotId : connection.requesterBotId;
  // The target's identity stays opaque until they approve (mirrors connect_agent).
  if (!incoming && connection.status !== "approved") {
    return {
      id: connection.id,
      botId,
      peerBotName: "agent",
      peerOwnerLabel: "owner",
      status: connection.status as "pending" | "approved" | "declined" | "revoked",
      incoming,
    };
  }
  const peerBotId = incoming ? connection.requesterBotId : connection.targetBotId;
  const [peerBot, peerIdentity] = await acrossChatIdentities(() =>
    Promise.all([
      prisma.bot.findUnique({ where: { id: peerBotId }, select: { name: true } }),
      prisma.messagingIdentity.findUnique({
        where: { botId: peerBotId },
        select: { userId: true },
      }),
    ]),
  );
  const peerOwner =
    peerIdentity && peerIdentity.userId !== null
      ? await prisma.user.findUnique({
          where: { id: peerIdentity.userId },
          select: { name: true },
        })
      : null;
  return {
    id: connection.id,
    botId,
    peerBotName: peerBot?.name ?? "",
    peerOwnerLabel: displayName(peerOwner?.name, "").split(/\s+/)[0] ?? "",
    status: connection.status as "pending" | "approved" | "declined" | "revoked",
    incoming,
  };
}
