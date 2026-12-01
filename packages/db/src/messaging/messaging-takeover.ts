import type { Actor, ConversationTakeover } from "@ella/contracts";
import { ClientError, evaluateAuthorization, takeoverStatusAfterExpiry } from "@ella/core";
import type { AuditEventInput } from "../account/audit-events.js";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";

/** How long a takeover lasts before the conversation falls back to waiting for a person. */
export const CONVERSATION_TAKEOVER_TTL_MS = 30 * 60 * 1000;

export type ConversationPermission =
  | "conversation:read"
  | "conversation:takeover"
  | "conversation:release"
  | "conversation:manage";

export interface TakeoverConversation {
  id: string;
  spaceId: string;
  botId: string;
  provider: string;
  workspaceId: string;
  externalKey: string;
  takeoverStatus: string;
  takeoverUserId: string | null;
  takeoverStartedAt: Date | null;
  takeoverExpiresAt: Date | null;
}

type Audit = (tx: Prisma.TransactionClient, input: AuditEventInput) => Promise<void>;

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

const CONVERSATION_SELECT = {
  id: true,
  spaceId: true,
  botId: true,
  provider: true,
  workspaceId: true,
  externalKey: true,
  takeoverStatus: true,
  takeoverUserId: true,
  takeoverStartedAt: true,
  takeoverExpiresAt: true,
} as const;

const LOCKED_COLUMNS = `
  "id", "spaceId", "botId", "provider", "workspaceId", "externalKey",
  "takeoverStatus", "takeoverUserId", "takeoverStartedAt", "takeoverExpiresAt"
`;

/** The Space's own authorization policy, the default permission check. */
function authorizationPermits(prisma: PrismaClient) {
  return async (
    actor: Actor,
    conversation: TakeoverConversation,
    permission: ConversationPermission,
  ): Promise<boolean> => {
    const space = await prisma.space.findUnique({
      where: { id: conversation.spaceId },
      select: { organizationId: true },
    });
    if (!space) return false;
    const subject = await resolveAuthorizationContext(prisma, {
      userId: actor.userId,
      workspaceId: conversation.spaceId,
      organizationId: space.organizationId,
    });
    if (!subject) return false;
    return evaluateAuthorization(subject, {
      action: permission,
      resource: {
        type: "conversation",
        id: conversation.id,
        organizationId: space.organizationId,
        spaceId: conversation.spaceId,
      },
    }).allowed;
  };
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

async function lockConversation(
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
  now?: () => Date;
}

export interface ConversationTakeoverService {
  takeover(actor: Actor, conversationId: string): Promise<ConversationTakeover>;
  release(
    actor: Actor,
    conversationId: string,
    summary?: string | null,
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
  const permits = options.permits ?? authorizationPermits(prisma);
  const audit = options.audit ?? recordAuditEventInTransaction;

  async function load(actor: Actor, conversationId: string): Promise<TakeoverConversation> {
    const row = await prisma.externalConversation.findFirst({
      where: { id: conversationId, spaceId: actor.spaceId },
      select: CONVERSATION_SELECT,
    });
    if (!row) {
      throw new ConversationTakeoverError(
        "NOT_FOUND",
        "Conversation not found.",
        "CONVERSATION_NOT_FOUND",
      );
    }
    return row;
  }

  async function requirePermission(
    actor: Actor,
    conversation: TakeoverConversation,
    permission: ConversationPermission,
  ): Promise<void> {
    if (await permits(actor, conversation, permission)) return;
    throw new ConversationTakeoverError(
      "FORBIDDEN",
      "You cannot manage this conversation.",
      "CONVERSATION_FORBIDDEN",
    );
  }

  return {
    async takeover(actor, conversationId) {
      const row = await load(actor, conversationId);
      await requirePermission(actor, row, "conversation:takeover");
      const at = now();
      return prisma.$transaction(async (tx) => {
        const current = await expireInTransaction(
          tx,
          await lockConversation(tx, row.id, row.spaceId),
          at,
          audit,
        );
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
          return conversationTakeoverDto({
            ...current,
            takeoverUserId: actor.userId,
            takeoverStartedAt: current.takeoverStartedAt ?? at,
            takeoverExpiresAt: new Date(at.getTime() + CONVERSATION_TAKEOVER_TTL_MS),
          });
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
          },
        });
        return conversationTakeoverDto({
          ...current,
          takeoverStatus: "human_active",
          takeoverUserId: actor.userId,
          takeoverStartedAt: at,
          takeoverExpiresAt: expiresAt,
        });
      });
    },

    async release(actor, conversationId, summary = null) {
      const row = await load(actor, conversationId);
      await requirePermission(actor, row, "conversation:release");
      const at = now();
      return prisma.$transaction(async (tx) => {
        const current = await expireInTransaction(
          tx,
          await lockConversation(tx, row.id, row.spaceId),
          at,
          audit,
        );
        if (current.takeoverStatus !== "human_active") {
          throw new ConversationTakeoverError(
            "CONFLICT",
            "The conversation is not being answered by a person.",
            "CONVERSATION_NOT_TAKEN",
          );
        }
        if (current.takeoverUserId !== null && current.takeoverUserId !== actor.userId) {
          await requirePermission(actor, current, "conversation:manage");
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
      });
    },
  };
}
