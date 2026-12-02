import type {
  Actor,
  AuthorizationResource,
  ConversationReplyInput,
  ConversationTakeover,
  ConversationTakeoverReason,
  ConversationTransferInput,
  ConversationTransferOptions,
  MessageBlock,
} from "@ella/contracts";
import { WIDGET_CONNECTION_PROVIDER, WIDGET_OPERATOR_NONCE_PREFIX } from "@ella/contracts";
import {
  ClientError,
  evaluateAuthorization,
  messagingThreadRoute,
  takeoverPausesAgent,
  takeoverStatusAfterExpiry,
} from "@ella/core";
import type { AuditEventInput } from "../account/audit-events.js";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import { loadSpaceContentKeys } from "../encryption/content-encryption.js";
import { appendEventInTransaction } from "../threads/events.js";
import { createThreadMessageInTransaction, loadMessageAuthor } from "../threads/messages.js";

/** How long a takeover lasts before the conversation falls back to waiting for a person. */
export const CONVERSATION_TAKEOVER_TTL_MS = 30 * 60 * 1000;

export type ConversationPermission =
  | "conversation:read"
  | "conversation:takeover"
  | "conversation:transfer"
  | "conversation:release"
  | "conversation:manage";

export interface TakeoverConversation {
  id: string;
  spaceId: string;
  botId: string;
  userId: string;
  provider: string;
  workspaceId: string;
  externalKey: string;
  conversationId: string;
  takeoverStatus: string;
  takeoverUserId: string | null;
  takeoverStartedAt: Date | null;
  takeoverExpiresAt: Date | null;
}

type TeamChatConversation = Pick<
  TakeoverConversation,
  "spaceId" | "userId" | "botId" | "conversationId" | "workspaceId"
>;

type Audit = (tx: Prisma.TransactionClient, input: AuditEventInput) => Promise<void>;

const TRANSFER_RECIPIENT_PERMISSIONS = ["conversation:read", "conversation:takeover"] as const;

export class ConversationTakeoverError extends ClientError {
  constructor(
    kind: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
    message: string,
    code: string = kind,
  ) {
    super(kind, message, code);
    this.name = "ConversationTakeoverError";
  }
}

/** States a person may take over from; a closed conversation accepts no hand-over. */
const TAKEOVER_FROM = new Set(["bot_active", "waiting_human", "bot_resuming"]);

const LOCKED_COLUMNS = `
  "id", "spaceId", "botId", "userId", "provider", "workspaceId", "externalKey", "conversationId",
  "takeoverStatus", "takeoverUserId", "takeoverStartedAt", "takeoverExpiresAt"
`;

/** The Space's own authorization policy, the default permission check. */
async function authorizationPermits(
  tx: Prisma.TransactionClient,
  userId: string,
  conversation: TakeoverConversation,
  permissions: readonly ConversationPermission[],
  channel?: AuthorizationResource,
): Promise<boolean> {
  const space = await tx.space.findUnique({
    where: { id: conversation.spaceId },
    select: { organizationId: true },
  });
  if (!space) return false;
  const subject = await resolveAuthorizationContext(tx, {
    userId,
    workspaceId: conversation.spaceId,
    organizationId: space.organizationId,
  });
  if (!subject) return false;
  const resource = {
    type: "conversation" as const,
    id: conversation.id,
    organizationId: space.organizationId,
    spaceId: conversation.spaceId,
  };
  return (
    permissions.every((action) => evaluateAuthorization(subject, { action, resource }).allowed) &&
    (!channel ||
      evaluateAuthorization(subject, { action: "connection:use", resource: channel }).allowed)
  );
}

export function conversationTakeoverDto(row: TakeoverConversation): ConversationTakeover {
  return {
    conversationId: row.id,
    status: row.takeoverStatus as ConversationTakeover["status"],
    takeoverUserId: row.takeoverUserId,
    takeoverStartedAt: row.takeoverStartedAt?.toISOString() ?? null,
    takeoverExpiresAt: row.takeoverExpiresAt?.toISOString() ?? null,
  };
}

/**
 * Moves a lapsed human takeover back to `waiting_human` inside its transaction, with an audit
 * row. A live takeover, or a conversation in another state, is returned unchanged. Callers use
 * the result rather than the pre-lock row, so an expired hand-over never keeps the bot silent.
 */
async function expireInTransaction(
  tx: Prisma.TransactionClient,
  row: TakeoverConversation,
  now: Date,
  audit: Audit,
): Promise<TakeoverConversation> {
  const next = takeoverStatusAfterExpiry(row, now);
  if (!next) return row;
  const { count } = await tx.externalConversation.updateMany({
    where: {
      id: row.id,
      takeoverStatus: "human_active",
      takeoverExpiresAt: { lte: now },
    },
    data: {
      takeoverStatus: next,
      takeoverUserId: null,
      takeoverStartedAt: null,
      takeoverExpiresAt: null,
    },
  });
  if (count === 0) return row;
  await audit(tx, {
    action: "messaging.conversation.expire",
    actor: { type: "system", label: "takeover deadline" },
    spaceId: row.spaceId,
    target: { type: "external_conversation", id: row.id },
    metadata: { fromStatus: "human_active", toStatus: next },
  });
  return {
    ...row,
    takeoverStatus: next,
    takeoverUserId: null,
    takeoverStartedAt: null,
    takeoverExpiresAt: null,
  };
}

/**
 * Applies a pending takeover deadline for a conversation, outside any request. The agent paths
 * call this before deciding to stay silent, so a lapsed hand-over never swallows a message: it
 * becomes `waiting_human` and the bot may answer again.
 */
export async function expireConversationTakeover(
  prisma: PrismaClient,
  conversation: Pick<
    TakeoverConversation,
    "id" | "spaceId" | "takeoverStatus" | "takeoverExpiresAt"
  >,
  options: { now?: Date; audit?: Audit } = {},
): Promise<Pick<TakeoverConversation, "takeoverStatus" | "takeoverExpiresAt">> {
  const now = options.now ?? new Date();
  if (!takeoverStatusAfterExpiry(conversation, now)) {
    return {
      takeoverStatus: conversation.takeoverStatus,
      takeoverExpiresAt: conversation.takeoverExpiresAt,
    };
  }
  const audit = options.audit ?? recordAuditEventInTransaction;
  return prisma.$transaction(async (tx) => {
    const row = await lockConversation(tx, conversation.id, conversation.spaceId);
    const current = await expireInTransaction(tx, row, now, audit);
    return {
      takeoverStatus: current.takeoverStatus,
      takeoverExpiresAt: current.takeoverExpiresAt,
    };
  });
}

/** Serialize changes to a conversation and writes that depend on its takeover state. */
export async function lockConversation(
  tx: Prisma.TransactionClient,
  conversationId: string,
  spaceId: string,
): Promise<TakeoverConversation> {
  const rows = await tx.$queryRawUnsafe<TakeoverConversation[]>(
    `SELECT ${LOCKED_COLUMNS} FROM "external_conversations"
     WHERE "id" = $1 AND "spaceId" = $2 FOR UPDATE`,
    conversationId,
    spaceId,
  );
  const row = rows[0];
  if (!row) {
    throw new ConversationTakeoverError(
      "NOT_FOUND",
      "Conversation not found.",
      "CONVERSATION_NOT_FOUND",
    );
  }
  return row;
}

export interface ConversationTakeoverOptions {
  /** Defaults to the Space's authorization policy. */
  permits?: (
    actor: Actor,
    conversation: TakeoverConversation,
    permission: ConversationPermission,
  ) => Promise<boolean>;
  /** Defaults to appending an audit event in the caller's transaction. */
  audit?: Audit;
  /** Records channel-specific work in the takeover transaction and returns its post-commit step. */
  prepareTakeover?: (
    tx: Prisma.TransactionClient,
    actor: Actor,
    conversation: TakeoverConversation,
  ) => Promise<(() => Promise<void>) | undefined>;
  /** The HTTP service supplies the deployment's current team-chat routes. */
  teamChatResume?: TeamChatResumeRoutes;
  /** Record outgoing rows alongside the operator's message, then send after commit. */
  prepareTeamReply?: (
    tx: Prisma.TransactionClient,
    reply: {
      provider: string;
      channel: string;
      replyThreadId: string | null;
      messageId: string;
      content: string;
    },
  ) => Promise<() => Promise<void>>;
  now?: () => Date;
}

export interface TeamChatResumeRoutes {
  installedProvider?: string;
  staticBotId?: string;
  staticProviders: readonly string[];
}

export interface ConversationTakeoverService {
  takeover(
    actor: Actor,
    conversationId: string,
    reasonCode?: ConversationTakeoverReason,
  ): Promise<ConversationTakeover>;
  transfer(actor: Actor, input: ConversationTransferInput): Promise<ConversationTakeover>;
  transferOptions(actor: Actor, conversationId: string): Promise<ConversationTransferOptions>;
  reply(
    actor: Actor,
    input: ConversationReplyInput,
  ): Promise<{
    messageId: string;
    threadId: string;
    eventSeq: number | null;
  }>;
  release(
    actor: Actor,
    conversationId: string,
    summary?: string | null,
    transaction?: Prisma.TransactionClient,
  ): Promise<ConversationTakeover>;
}

/**
 * The server-side hand-over state machine. A person takes a conversation only with
 * `conversation:takeover`; one conversation has one holder at a time; only the holder (or
 * `conversation:manage`) may hand it back, which resumes the bot. Every move is audited and the
 * audit row commits with the move.
 */
export function createConversationTakeover(
  prisma: PrismaClient,
  options: ConversationTakeoverOptions = {},
): ConversationTakeoverService {
  const now = options.now ?? (() => new Date());
  const audit = options.audit ?? recordAuditEventInTransaction;

  async function requirePermission(
    tx: Prisma.TransactionClient,
    actor: Actor,
    conversation: TakeoverConversation,
    permission: ConversationPermission,
  ): Promise<void> {
    const allowed = options.permits
      ? await options.permits(actor, conversation, permission)
      : await authorizationPermits(tx, actor.userId, conversation, [permission]);
    if (allowed) return;
    throw new ConversationTakeoverError(
      "FORBIDDEN",
      "You cannot manage this conversation.",
      "CONVERSATION_FORBIDDEN",
    );
  }

  function currentHolder(conversation: TakeoverConversation, at: Date): string {
    if (!takeoverPausesAgent(conversation, at) || conversation.takeoverUserId === null) {
      throw new ConversationTakeoverError(
        "CONFLICT",
        "Only a conversation being answered by a person can be transferred.",
        "CONVERSATION_NOT_TAKEN",
      );
    }
    return conversation.takeoverUserId;
  }

  return {
    async takeover(actor, conversationId, reasonCode = "operator_decision") {
      const commit = async (tx: Prisma.TransactionClient) => {
        const row = await lockConversation(tx, conversationId, actor.spaceId);
        await requirePermission(tx, actor, row, "conversation:takeover");
        const at = now();
        const current = await expireInTransaction(tx, row, at, audit);
        if (current.takeoverStatus === "closed") {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "A closed conversation cannot be taken over.",
            "CONVERSATION_CLOSED",
          );
        }
        if (current.takeoverStatus === "human_active") {
          if (current.takeoverUserId !== null && current.takeoverUserId !== actor.userId) {
            throw new ConversationTakeoverError(
              "CONFLICT",
              "Someone else is already answering this conversation.",
              "CONVERSATION_TAKEN",
            );
          }
          // Taking over again refreshes the deadline; the holder does not change.
          const { count } = await tx.externalConversation.updateMany({
            where: { id: current.id, takeoverStatus: "human_active" },
            data: {
              takeoverUserId: actor.userId,
              takeoverStartedAt: current.takeoverStartedAt ?? at,
              takeoverExpiresAt: new Date(at.getTime() + CONVERSATION_TAKEOVER_TTL_MS),
            },
          });
          if (count === 0) {
            throw new ConversationTakeoverError(
              "CONFLICT",
              "The conversation changed while you were taking it.",
              "CONVERSATION_CHANGED",
            );
          }
          return {
            state: conversationTakeoverDto({
              ...current,
              takeoverUserId: actor.userId,
              takeoverStartedAt: current.takeoverStartedAt ?? at,
              takeoverExpiresAt: new Date(at.getTime() + CONVERSATION_TAKEOVER_TTL_MS),
            }),
          };
        }
        if (!TAKEOVER_FROM.has(current.takeoverStatus)) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The conversation cannot be taken over from its current state.",
            "CONVERSATION_STATE",
          );
        }
        const expiresAt = new Date(at.getTime() + CONVERSATION_TAKEOVER_TTL_MS);
        const { count } = await tx.externalConversation.updateMany({
          where: {
            id: current.id,
            takeoverStatus: { in: [...TAKEOVER_FROM] },
          },
          data: {
            takeoverStatus: "human_active",
            takeoverUserId: actor.userId,
            takeoverStartedAt: at,
            takeoverExpiresAt: expiresAt,
          },
        });
        if (count === 0) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The conversation changed while you were taking it.",
            "CONVERSATION_CHANGED",
          );
        }
        await audit(tx, {
          action: "messaging.conversation.takeover",
          actor: { type: "user", id: actor.userId },
          spaceId: current.spaceId,
          target: { type: "external_conversation", id: current.id },
          metadata: {
            fromStatus: current.takeoverStatus,
            toStatus: "human_active",
            toUserId: actor.userId,
            takeoverReason: reasonCode,
          },
        });
        const afterCommit = await options.prepareTakeover?.(tx, actor, current);
        return {
          state: conversationTakeoverDto({
            ...current,
            takeoverStatus: "human_active",
            takeoverUserId: actor.userId,
            takeoverStartedAt: at,
            takeoverExpiresAt: expiresAt,
          }),
          afterCommit,
        };
      };
      const { state, afterCommit } = await withTransactionRetry(() =>
        prisma.$transaction(commit, THREAD_LOCK_TRANSACTION_OPTIONS),
      );
      await afterCommit?.();
      return state;
    },

    async transferOptions(actor, conversationId) {
      const current = await prisma.externalConversation.findFirst({
        where: { id: conversationId, spaceId: actor.spaceId },
      });
      if (!current) {
        throw new ConversationTakeoverError(
          "NOT_FOUND",
          "Conversation not found.",
          "CONVERSATION_NOT_FOUND",
        );
      }
      await requirePermission(prisma, actor, current, "conversation:transfer");
      const expectedTakeoverUserId = currentHolder(current, now());
      const teamRoutes = options.teamChatResume;
      const team = current.provider !== WIDGET_CONNECTION_PROVIDER;
      const channel =
        team && teamRoutes
          ? await runAsSystem("list people for the authorized team-chat channel", () =>
              teamReplyConnection(prisma, current, teamRoutes),
            )
          : null;
      if (team && !channel) return { expectedTakeoverUserId, recipients: [] };
      const members = await prisma.spaceMember.findMany({
        where: {
          spaceId: current.spaceId,
          userId: { not: expectedTakeoverUserId },
          member: { user: { deactivatedAt: null } },
        },
        select: { userId: true, member: { select: { user: { select: { name: true } } } } },
        orderBy: [{ member: { user: { name: "asc" } } }, { userId: "asc" }],
      });
      const candidates = await Promise.all(
        members.map(async ({ userId, member }) =>
          (await authorizationPermits(
            prisma,
            userId,
            current,
            TRANSFER_RECIPIENT_PERMISSIONS,
            channel?.resource,
          ))
            ? { userId, name: member.user.name }
            : null,
        ),
      );
      return {
        expectedTakeoverUserId,
        recipients: candidates.filter((member) => member !== null),
      };
    },

    async transfer(actor, input) {
      return withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          const current = await lockConversation(tx, input.conversationId, actor.spaceId);
          await requirePermission(tx, actor, current, "conversation:transfer");
          const at = now();
          const holder = currentHolder(current, at);
          if (holder !== input.expectedTakeoverUserId) {
            throw new ConversationTakeoverError(
              "CONFLICT",
              "Someone else is now answering this conversation.",
              "CONVERSATION_CHANGED",
            );
          }
          if (input.recipientUserId === holder) {
            throw new ConversationTakeoverError("BAD_REQUEST", "Choose a different person.");
          }
          const team = current.provider !== WIDGET_CONNECTION_PROVIDER;
          const teamRoutes = options.teamChatResume;
          const channel =
            team && teamRoutes
              ? await runAsSystemInTransaction(tx, "check the authorized transfer channel", () =>
                  teamReplyConnection(tx, current, teamRoutes),
                )
              : null;
          if (team && !channel) {
            throw new ConversationTakeoverError(
              "CONFLICT",
              "This chat is unavailable.",
              "CONVERSATION_REPLY_UNAVAILABLE",
            );
          }
          const recipient = await tx.user.findFirst({
            where: { id: input.recipientUserId, deactivatedAt: null },
            select: { id: true },
          });
          if (
            !recipient ||
            !(await authorizationPermits(
              tx,
              recipient.id,
              current,
              TRANSFER_RECIPIENT_PERMISSIONS,
              channel?.resource,
            ))
          ) {
            throw new ConversationTakeoverError(
              "FORBIDDEN",
              "This person cannot take over the conversation.",
              "CONVERSATION_RECIPIENT_FORBIDDEN",
            );
          }
          const changed = {
            takeoverUserId: recipient.id,
            takeoverStartedAt: at,
            takeoverExpiresAt: new Date(at.getTime() + CONVERSATION_TAKEOVER_TTL_MS),
          };
          await tx.externalConversation.update({ where: { id: current.id }, data: changed });
          await audit(tx, {
            action: "messaging.conversation.transfer",
            actor: { type: "user", id: actor.userId },
            spaceId: current.spaceId,
            target: { type: "external_conversation", id: current.id },
            metadata: {
              fromUserId: holder,
              toUserId: recipient.id,
              fromStatus: current.takeoverStatus,
              toStatus: current.takeoverStatus,
            },
          });
          return conversationTakeoverDto({ ...current, ...changed });
        }, THREAD_LOCK_TRANSACTION_OPTIONS),
      );
    },

    async reply(actor, input) {
      await loadSpaceContentKeys(prisma, actor.spaceId);
      const commit = async (tx: Prisma.TransactionClient) => {
        const current = await lockConversation(tx, input.conversationId, actor.spaceId);
        await requirePermission(tx, actor, current, "conversation:takeover");
        if (!takeoverPausesAgent(current, now())) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "Take over the conversation before replying.",
            "CONVERSATION_NOT_TAKEN",
          );
        }
        if (current.takeoverUserId !== actor.userId) {
          throw new ConversationTakeoverError(
            "FORBIDDEN",
            "Only the person answering this conversation can reply.",
            "CONVERSATION_FORBIDDEN",
          );
        }
        const isWidget = current.provider === WIDGET_CONNECTION_PROVIDER;
        const team =
          !isWidget && options.teamChatResume && options.prepareTeamReply
            ? await authorizeTeamReply(tx, current, actor, options.teamChatResume)
            : null;
        if (!(isWidget ? await widgetOperatorCanReply(tx, current) : team)) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "This chat is unavailable.",
            "CONVERSATION_REPLY_UNAVAILABLE",
          );
        }
        const reply = await recordOperatorReply(
          tx,
          current,
          actor,
          input,
          audit,
          isWidget ? WIDGET_OPERATOR_NONCE_PREFIX : "team-operator:",
        );
        const afterCommit =
          team && reply.eventSeq !== null
            ? await options.prepareTeamReply?.(tx, {
                provider: team.provider,
                ...(await teamReplyTarget(tx, current, input.replyToMessageId)),
                messageId: reply.messageId,
                content: input.content,
              })
            : undefined;
        return { reply, afterCommit };
      };
      const { reply, afterCommit } = await withTransactionRetry(() =>
        prisma.$transaction(commit, THREAD_LOCK_TRANSACTION_OPTIONS),
      );
      await afterCommit?.();
      return reply;
    },

    async release(actor, conversationId, summary = null, transaction) {
      const commit = async (tx: Prisma.TransactionClient) => {
        const row = await lockConversation(tx, conversationId, actor.spaceId);
        await requirePermission(tx, actor, row, "conversation:release");
        const current = await expireInTransaction(tx, row, now(), audit);
        if (current.takeoverStatus !== "human_active") {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The conversation is not being answered by a person.",
            "CONVERSATION_NOT_TAKEN",
          );
        }
        if (current.takeoverUserId !== null && current.takeoverUserId !== actor.userId) {
          await requirePermission(tx, actor, current, "conversation:manage");
        }
        const canResume =
          current.provider === WIDGET_CONNECTION_PROVIDER
            ? await widgetCanResume(tx, current)
            : !options.teamChatResume ||
              (await teamChatCanResume(tx, current, options.teamChatResume));
        if (!canResume) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The agent or channel is unavailable. A person still has this conversation.",
            "CONVERSATION_RESUME_UNAVAILABLE",
          );
        }
        const { count } = await tx.externalConversation.updateMany({
          where: { id: current.id, takeoverStatus: "human_active" },
          data: {
            takeoverStatus: "bot_active",
            takeoverUserId: null,
            takeoverStartedAt: null,
            takeoverExpiresAt: null,
          },
        });
        if (count === 0) {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The conversation changed while you were releasing it.",
            "CONVERSATION_CHANGED",
          );
        }
        await audit(tx, {
          action: "messaging.conversation.release",
          actor: { type: "user", id: actor.userId },
          spaceId: current.spaceId,
          target: { type: "external_conversation", id: current.id },
          metadata: {
            fromStatus: "human_active",
            toStatus: "bot_active",
            summaryProvided: Boolean(summary && summary.trim().length > 0),
          },
        });
        return conversationTakeoverDto({
          ...current,
          takeoverStatus: "bot_active",
          takeoverUserId: null,
          takeoverStartedAt: null,
          takeoverExpiresAt: null,
        });
      };
      return transaction
        ? commit(transaction)
        : withTransactionRetry(() => prisma.$transaction(commit, THREAD_LOCK_TRANSACTION_OPTIONS));
    },
  };
}

function activeWidgetInstallation(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
) {
  return tx.messagingInstallation.findFirst({
    where: {
      provider: WIDGET_CONNECTION_PROVIDER,
      workspaceId: conversation.workspaceId,
      spaceId: conversation.spaceId,
      botId: conversation.botId,
      status: "active",
      bot: { spaceId: conversation.spaceId, archivedAt: null },
    },
    select: {
      id: true,
      userId: true,
      widgetOrigins: true,
      bot: { select: { userId: true } },
      space: { select: { organizationId: true } },
    },
  });
}

/** The operator may hand off, but the connection's execution identity must still be allowed to run. */
async function widgetCanResume(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
): Promise<boolean> {
  return runAsSystemInTransaction(
    tx,
    "recheck execution access for the authorized widget",
    async () => {
      const installation = await activeWidgetInstallation(tx, conversation);
      if (!installation || installation.userId !== conversation.userId) return false;
      const session = await tx.channelVisitorSession.findUnique({
        where: {
          id: conversation.conversationId,
          spaceId: conversation.spaceId,
          connectionId: installation.id,
          externalConversationId: conversation.id,
          origin: { in: installation.widgetOrigins },
        },
        select: { id: true },
      });
      if (!session) return false;

      return agentCanUseChannel(tx, conversation, installation.space.organizationId, {
        botOwner: installation.bot.userId,
        connection: { id: installation.id, ownerUserId: installation.userId },
      });
    },
  );
}

async function teamChatCanResume(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  routes: TeamChatResumeRoutes,
): Promise<boolean> {
  return runAsSystemInTransaction(
    tx,
    "recheck execution access for the authorized team chat",
    async () => {
      const route = await currentTeamChatRoute(tx, conversation, routes);
      return route !== null && agentCanUseChannel(tx, conversation, route.organizationId, route);
    },
  );
}

/** Recheck a stored conversation's active binding. Operator actions also restrict it to their configured routes. */
export async function currentTeamChatRoute(
  tx: Prisma.TransactionClient,
  conversation: TeamChatConversation,
  routes?: TeamChatResumeRoutes,
): Promise<{
  provider: string;
  organizationId: string;
  botOwner: string;
  connection: { id: string; ownerUserId?: string };
} | null> {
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
export async function teamReplyConnection(
  db: Prisma.TransactionClient,
  conversation: TeamChatConversation,
  routes: TeamChatResumeRoutes,
) {
  const route = await currentTeamChatRoute(db, conversation, routes);
  if (!route) return null;
  const member = await db.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: conversation.spaceId, userId: route.botOwner } },
    select: { id: true },
  });
  if (!member) return null;
  return {
    provider: route.provider,
    resource: {
      type: "connection",
      organizationId: route.organizationId,
      spaceId: conversation.spaceId,
      ...route.connection,
    },
  };
}

async function authorizeTeamReply(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  actor: Actor,
  routes: TeamChatResumeRoutes,
) {
  const route = await runAsSystemInTransaction(
    tx,
    "check the authorized team-chat connection",
    () => teamReplyConnection(tx, conversation, routes),
  );
  if (!route) return null;
  const subject = await resolveAuthorizationContext(tx, {
    userId: actor.userId,
    workspaceId: actor.spaceId,
    organizationId: route.resource.organizationId,
  });
  if (
    !subject ||
    !evaluateAuthorization(subject, {
      action: "connection:use",
      resource: route.resource,
    }).allowed
  ) {
    throw new ConversationTakeoverError(
      "FORBIDDEN",
      "You cannot use this channel.",
      "CONVERSATION_FORBIDDEN",
    );
  }
  return route;
}

async function teamReplyTarget(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  replyToMessageId?: string,
) {
  const target = await tx.externalMessage.findFirst({
    where: {
      id: replyToMessageId,
      externalConversationId: conversation.id,
      senderIsBot: false,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { replyThreadId: true },
  });
  if (replyToMessageId && !target) {
    throw new ConversationTakeoverError(
      "NOT_FOUND",
      "The message you are replying to is unavailable.",
      "CONVERSATION_REPLY_TARGET_NOT_FOUND",
    );
  }
  return {
    channel:
      replyToMessageId && !target?.replyThreadId
        ? teamChannelAddress(conversation)
        : conversation.conversationId,
    replyThreadId: target?.replyThreadId ?? null,
  };
}

/** The key names the channel even if a newer inbound event gave the address a thread suffix. */
function teamChannelAddress(conversation: TakeoverConversation): string {
  const { conversationId, externalKey } = conversation;
  const route = messagingThreadRoute(conversationId);
  if (!route) return conversationId;
  const installationPrefix = route.installationId ? `${route.installationId}:` : "";
  if (!externalKey.startsWith(installationPrefix)) return conversationId;
  const key = externalKey.slice(installationPrefix.length);
  return route.address.startsWith(`${key}:`)
    ? `${conversationId.slice(0, -route.address.length)}${key}`
    : conversationId;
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

async function widgetOperatorCanReply(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
) {
  return runAsSystemInTransaction(
    tx,
    "check the authorized conversation's widget connection",
    async () => {
      const installation = await activeWidgetInstallation(tx, conversation);
      return (
        installation &&
        (await tx.spaceMember.findUnique({
          where: { spaceId_userId: { spaceId: conversation.spaceId, userId: installation.userId } },
          select: { id: true },
        }))
      );
    },
  );
}

async function recordOperatorReply(
  tx: Prisma.TransactionClient,
  conversation: TakeoverConversation,
  actor: Actor,
  input: ConversationReplyInput,
  audit: Audit,
  noncePrefix: string,
) {
  const thread = await tx.thread.findFirst({
    where: { externalConversationId: conversation.id, spaceId: conversation.spaceId },
    select: { id: true },
  });
  if (!thread) {
    throw new ConversationTakeoverError(
      "CONFLICT",
      "This chat is unavailable.",
      "CONVERSATION_REPLY_UNAVAILABLE",
    );
  }

  const threadId = thread.id;
  const clientNonce = `${noncePrefix}${actor.userId}:${input.clientNonce}`;
  const key = { threadId_clientNonce: { threadId, clientNonce } };
  const existing = await tx.message.findUnique({ where: key, select: { id: true } });
  if (existing) return { messageId: existing.id, threadId, eventSeq: null };
  const pruned = await tx.prunedMessageNonce.findUnique({
    where: key,
    select: { messageId: true },
  });
  if (pruned) return { messageId: pruned.messageId, threadId, eventSeq: null };

  const blocks: MessageBlock[] = [{ kind: "text", text: input.content }];
  const message = await createThreadMessageInTransaction(tx, {
    threadId,
    role: "user",
    authorUserId: actor.userId,
    clientNonce,
    blocks,
  });
  const author = await loadMessageAuthor(tx, actor.userId);
  const event = await appendEventInTransaction(tx, {
    spaceId: conversation.spaceId,
    threadId,
    botId: conversation.botId,
    type: "thread.message.created",
    payload: { messageId: message.id, role: "user", blocks, author },
  });
  await audit(tx, {
    action: "messaging.conversation.reply",
    actor: { type: "user", id: actor.userId },
    spaceId: conversation.spaceId,
    target: { type: "external_conversation", id: conversation.id },
    metadata: { messageId: message.id },
  });
  return { messageId: message.id, threadId, eventSeq: event.seq };
}
