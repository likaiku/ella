import type {
  Actor,
  ChannelRoutingPolicy,
  ChannelRoutingPolicySaveInput,
  ChannelRoutingPolicyVersion,
  InboundRoutingFailureListInput,
  InboundRoutingFailurePage,
} from "@ella/contracts";
import { ChannelRoutingRulesSchema, InboundRoutingFailureReasonSchema } from "@ella/contracts";
import { ClientError, evaluateAuthorization } from "@ella/core";
import { resolveAuthorizationContext } from "../authorization/context.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";

type Db = PrismaClient | Prisma.TransactionClient;
type PolicyRow = Prisma.ChannelRoutingPolicyGetPayload<object>;
type VersionRow = Prisma.ChannelRoutingPolicyVersionGetPayload<object>;

export class ChannelRoutingPolicyError extends ClientError {
  constructor(
    kind: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
    message: string,
    code: string = kind,
  ) {
    super(kind, message, code);
    this.name = "ChannelRoutingPolicyError";
  }
}

function readRules(row: { id: string; rules: Prisma.JsonValue }): ChannelRoutingPolicy["rules"] {
  return readJsonColumn(
    ChannelRoutingRulesSchema,
    row.rules,
    { table: "channel_routing_policies", column: "rules", id: row.id },
    { fallback: [] },
  );
}

function toPolicy(row: PolicyRow): ChannelRoutingPolicy {
  return {
    id: row.id,
    connectionId: row.connectionId,
    priority: row.priority,
    enabled: row.enabled,
    version: row.version,
    rules: readRules(row),
  };
}

function toVersion(row: VersionRow): ChannelRoutingPolicyVersion {
  return {
    version: row.version,
    rules: readJsonColumn(
      ChannelRoutingRulesSchema,
      row.rules,
      { table: "channel_routing_policy_versions", column: "rules", id: row.id },
      { fallback: [] },
    ),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function readInboundRoutingPolicies(
  db: Db,
  input: { spaceId: string; connectionId: string | null },
): Promise<ChannelRoutingPolicy[]> {
  const rows = await db.channelRoutingPolicy.findMany({
    where: {
      spaceId: input.spaceId,
      enabled: true,
      OR: [{ connectionId: null }, { connectionId: input.connectionId }],
    },
  });
  return rows.map(toPolicy);
}

/** Every agent a set of rules can send a conversation to. */
function agentIdsIn(rules: ChannelRoutingPolicy["rules"]): string[] {
  return [...new Set(rules.flatMap((rule) => (rule.kind === "fallback" ? [] : [rule.botId])))];
}

const POLICY_BOT_SELECT = {
  id: true,
  userId: true,
  archivedAt: true,
  space: { select: { organizationId: true } },
} satisfies Prisma.BotSelect;

/**
 * A policy may only name agents its editor may manage: routing decides which agent answers
 * strangers, so an editor must not be able to point that at an agent they do not control.
 */
async function assertManagesAgents(db: Db, actor: Actor, botIds: readonly string[]): Promise<void> {
  for (const botId of botIds) {
    const bot = await db.bot.findFirst({
      where: { id: botId, spaceId: actor.spaceId },
      select: POLICY_BOT_SELECT,
    });
    if (!bot) {
      throw new ChannelRoutingPolicyError(
        "NOT_FOUND",
        "Agent not found.",
        "ROUTING_AGENT_NOT_FOUND",
      );
    }
    if (bot.archivedAt) {
      throw new ChannelRoutingPolicyError(
        "BAD_REQUEST",
        "An archived agent cannot receive routed conversations.",
        "ROUTING_AGENT_ARCHIVED",
      );
    }
    const subject = await resolveAuthorizationContext(db, {
      userId: actor.userId,
      workspaceId: actor.spaceId,
      organizationId: bot.space.organizationId,
    });
    const allowed =
      subject !== null &&
      evaluateAuthorization(subject, {
        action: "bot:manage",
        resource: {
          type: "bot",
          id: bot.id,
          organizationId: bot.space.organizationId,
          spaceId: actor.spaceId,
          ownerUserId: bot.userId,
        },
      }).allowed;
    if (!allowed) {
      throw new ChannelRoutingPolicyError(
        "FORBIDDEN",
        "You cannot route conversations to an agent you do not manage.",
        "ROUTING_AGENT_FORBIDDEN",
      );
    }
  }
}

async function assertConnectionInSpace(
  db: Db,
  spaceId: string,
  connectionId: string | null,
): Promise<void> {
  if (!connectionId) return;
  const connection = await db.messagingInstallation.findFirst({
    where: { id: connectionId, spaceId },
    select: { id: true },
  });
  if (!connection) {
    throw new ChannelRoutingPolicyError(
      "NOT_FOUND",
      "Connection not found.",
      "ROUTING_CONNECTION_NOT_FOUND",
    );
  }
}

async function requireRoutingAccess(
  db: Db,
  actor: Actor,
  action: "conversation:read" | "conversation:manage",
): Promise<void> {
  const scope = await db.space.findUnique({
    where: { id: actor.spaceId },
    select: { organizationId: true },
  });
  const subject =
    scope &&
    (await resolveAuthorizationContext(db, {
      userId: actor.userId,
      workspaceId: actor.spaceId,
      organizationId: scope.organizationId,
    }));
  if (
    !scope ||
    !subject ||
    !evaluateAuthorization(subject, {
      action,
      resource: { ...scope, type: "space", id: actor.spaceId, spaceId: actor.spaceId },
    }).allowed
  ) {
    throw new ChannelRoutingPolicyError(
      "FORBIDDEN",
      "You cannot access channel routing.",
      "ROUTING_FORBIDDEN",
    );
  }
}

function samePolicy(row: PolicyRow, input: ChannelRoutingPolicySaveInput): boolean {
  if (
    row.priority !== input.priority ||
    row.enabled !== input.enabled ||
    row.connectionId !== (input.connectionId ?? null)
  ) {
    return false;
  }
  return JSON.stringify(readRules(row)) === JSON.stringify(input.rules);
}

export interface ChannelRoutingPolicies {
  list(actor: Actor): Promise<ChannelRoutingPolicy[]>;
  failures(actor: Actor, input: InboundRoutingFailureListInput): Promise<InboundRoutingFailurePage>;
  save(actor: Actor, input: ChannelRoutingPolicySaveInput): Promise<ChannelRoutingPolicy>;
  history(actor: Actor, policyId: string): Promise<ChannelRoutingPolicyVersion[]>;
}

/**
 * Routing policies are versioned settings, one row per policy plus an append-only history. A
 * save validates every agent it names against the editor's authority, then either creates
 * version 1 or appends the next version in the same transaction that moves the current row. An
 * unchanged save writes nothing, so a page that saves what it loaded adds no version.
 */
export function createChannelRoutingPolicies(prisma: PrismaClient): ChannelRoutingPolicies {
  return {
    async list(actor) {
      await requireRoutingAccess(prisma, actor, "conversation:read");
      const rows = await prisma.channelRoutingPolicy.findMany({
        where: { spaceId: actor.spaceId },
        orderBy: [{ priority: "asc" }, { id: "asc" }],
      });
      return rows.map(toPolicy);
    },

    async failures(actor, { cursor, limit }) {
      await requireRoutingAccess(prisma, actor, "conversation:read");
      const scope = {
        externalConversation: { spaceId: actor.spaceId },
        status: "routing_failed",
        engagementReason: { in: InboundRoutingFailureReasonSchema.options },
      };
      const after = cursor
        ? await prisma.externalMessage.findFirst({
            where: { ...scope, id: cursor },
            select: { id: true, createdAt: true },
          })
        : null;
      if (cursor && !after) return { items: [], nextCursor: null };
      const rows = await prisma.externalMessage.findMany({
        where: {
          ...scope,
          ...(after
            ? {
                OR: [
                  { createdAt: { lt: after.createdAt } },
                  { createdAt: after.createdAt, id: { lt: after.id } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          engagementReason: true,
          createdAt: true,
          routingPolicyVersion: true,
          externalConversation: { select: { id: true, displayName: true, provider: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });
      const items = rows.slice(0, limit).map((row) => ({
        id: row.id,
        conversationId: row.externalConversation.id,
        conversationName: row.externalConversation.displayName,
        provider: row.externalConversation.provider,
        reason: InboundRoutingFailureReasonSchema.parse(row.engagementReason),
        failedAt: row.createdAt.toISOString(),
        policyVersion: row.routingPolicyVersion,
      }));
      return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
    },

    async save(actor, input) {
      await requireRoutingAccess(prisma, actor, "conversation:manage");
      await assertManagesAgents(prisma, actor, agentIdsIn(input.rules));
      const connectionId = input.connectionId ?? null;
      const connectionIds = new Set([
        connectionId,
        ...input.rules.flatMap((rule) => (rule.kind === "connection" ? [rule.connectionId] : [])),
      ]);
      for (const id of connectionIds) await assertConnectionInSpace(prisma, actor.spaceId, id);
      const rules: Prisma.InputJsonValue = input.rules;

      const saved = await prisma.$transaction(async (tx) => {
        if (!input.policyId) {
          const created = await tx.channelRoutingPolicy.create({
            data: {
              spaceId: actor.spaceId,
              connectionId,
              priority: input.priority,
              enabled: input.enabled,
              version: 1,
              rules,
            },
          });
          await tx.channelRoutingPolicyVersion.create({
            data: { policyId: created.id, spaceId: actor.spaceId, version: 1, rules },
          });
          return created;
        }

        const current = await tx.channelRoutingPolicy.findFirst({
          where: { id: input.policyId, spaceId: actor.spaceId },
        });
        if (!current) {
          throw new ChannelRoutingPolicyError(
            "NOT_FOUND",
            "Routing policy not found.",
            "ROUTING_POLICY_NOT_FOUND",
          );
        }
        if (samePolicy(current, input)) return current;

        const nextVersion = current.version + 1;
        const { count } = await tx.channelRoutingPolicy.updateMany({
          where: { id: current.id, spaceId: actor.spaceId, version: current.version },
          data: {
            connectionId,
            priority: input.priority,
            enabled: input.enabled,
            version: nextVersion,
            rules,
          },
        });
        if (count === 0) {
          throw new ChannelRoutingPolicyError(
            "CONFLICT",
            "The policy changed while you were editing it. Reload and try again.",
            "ROUTING_POLICY_CONFLICT",
          );
        }
        // The snapshot goes in with the move: history and current version agree, or neither does.
        await tx.channelRoutingPolicyVersion.create({
          data: {
            policyId: current.id,
            spaceId: actor.spaceId,
            version: nextVersion,
            rules,
          },
        });
        return tx.channelRoutingPolicy.findUniqueOrThrow({ where: { id: current.id } });
      });

      return toPolicy(saved);
    },

    async history(actor, policyId) {
      await requireRoutingAccess(prisma, actor, "conversation:read");
      const policy = await prisma.channelRoutingPolicy.findFirst({
        where: { id: policyId, spaceId: actor.spaceId },
        select: { id: true },
      });
      if (!policy) {
        throw new ChannelRoutingPolicyError(
          "NOT_FOUND",
          "Routing policy not found.",
          "ROUTING_POLICY_NOT_FOUND",
        );
      }
      const rows = await prisma.channelRoutingPolicyVersion.findMany({
        where: { policyId: policy.id, spaceId: actor.spaceId },
        orderBy: { version: "desc" },
      });
      return rows.map(toVersion);
    },
  };
}
