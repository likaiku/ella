import type { JobPublisher } from "@ella/adapter-kit";
import { messagingSendJob } from "@ella/adapter-kit";
import type { MessagingFailedDelivery } from "@ella/contracts";
import { MessagingDeliveryFailureCodeSchema } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { Prisma, PrismaClient } from "@ella/db";
import { recordAuditEventInTransaction, runAsSystem } from "@ella/db";
import type { OutboundLane } from "./messaging-delivery.js";
import { MESSAGING_SEND_BACKUP_MS } from "./messaging-delivery.js";

/** How many deliveries one status list returns. */
export const FAILED_DELIVERY_LIMIT = 20;

/** How many recent rows one status list scans before resolving which Space owns each. */
const DELIVERY_SCAN = 200;

/** Stored kinds as a reader sees them: a group intro is a group post, and lies about nothing else. */
const KIND: Record<string, MessagingFailedDelivery["kind"]> = {
  dm: "direct",
  group: "group",
  intro: "group",
  team: "team",
};

export type FailedDeliveriesDeps = {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueueIn">;
  /** Sends a conversation's queued rows now, in this process; its backup job is recorded as usual. */
  send: (lanes: OutboundLane[]) => Promise<void>;
};

type AuthorizeResend = (tx: Prisma.TransactionClient) => Promise<string>;

type DeliveryRow = {
  id: string;
  kind: string;
  identityId: string | null;
  threadId: string | null;
  sourceMessageId: string | null;
  groupConversationId: string | null;
  status: string;
  deliveredAt: Date | null;
  failureCode: string | null;
  updatedAt: Date;
};

const DELIVERY_ROW = {
  id: true,
  kind: true,
  identityId: true,
  threadId: true,
  sourceMessageId: true,
  groupConversationId: true,
  status: true,
  deliveredAt: true,
  failureCode: true,
  updatedAt: true,
} as const;

/**
 * Failed and unconfirmed chat replies, and retrying known failures. An outbound row belongs to no
 * Space of its own: its conversation does, through the linked account or the thread it was posted
 * to, so every answer here resolves that conversation first and answers an unknown or other
 * Space's row as not found.
 */
export function createFailedDeliveries(deps: FailedDeliveriesDeps) {
  return {
    list: (input: { spaceId: string }): Promise<MessagingFailedDelivery[]> =>
      runAsSystem("list chat replies that could not be delivered", async () => {
        const rows = await list(deps, input.spaceId, "failed");
        return rows.map(({ id, kind, updatedAt, failureCode }) => ({
          id,
          kind,
          failedAt: updatedAt,
          failureCode,
          canRetry: failureCode === "retry_exhausted",
        }));
      }),
    listUnconfirmed: (input: { spaceId: string }) =>
      runAsSystem("list unconfirmed chat replies", async () => {
        const rows = await list(deps, input.spaceId, "unknown");
        return rows.map(({ id, kind, updatedAt }) => ({ id, kind, updatedAt }));
      }),
    resend: (input: { spaceId: string; id: string }, authorize?: AuthorizeResend): Promise<void> =>
      runAsSystem("send a chat reply again", () => resend(deps, input, authorize)),
  };
}

export type FailedDeliveries = ReturnType<typeof createFailedDeliveries>;

function refusal(): ClientError {
  return new ClientError("NOT_FOUND", "Message not found.", "messaging_delivery_not_found");
}

async function list(deps: FailedDeliveriesDeps, spaceId: string, status: "failed" | "unknown") {
  const rows = await deps.prisma.messagingOutbound.findMany({
    where: { status, deliveredAt: null },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: DELIVERY_SCAN,
    select: DELIVERY_ROW,
  });
  const spaces = await spacesOf(deps.prisma, rows);
  const deliveries: Array<{
    id: string;
    kind: MessagingFailedDelivery["kind"];
    updatedAt: string;
    failureCode?: MessagingFailedDelivery["failureCode"];
  }> = [];
  for (const row of rows) {
    const kind = KIND[row.kind];
    // A row this release does not know is left for the release that recorded it.
    if (!kind || spaces.get(row.id) !== spaceId) continue;
    deliveries.push({
      id: row.id,
      kind,
      updatedAt: row.updatedAt.toISOString(),
      failureCode: MessagingDeliveryFailureCodeSchema.safeParse(row.failureCode).data,
    });
    if (deliveries.length === FAILED_DELIVERY_LIMIT) break;
  }
  return deliveries;
}

async function resend(
  deps: FailedDeliveriesDeps,
  input: { spaceId: string; id: string },
  authorize: AuthorizeResend | undefined,
): Promise<void> {
  const lane = await deps.prisma.$transaction(async (tx) => {
    const operator = await authorize?.(tx);
    const row = await tx.messagingOutbound.findUnique({
      where: { id: input.id },
      select: DELIVERY_ROW,
    });
    if (!row) throw refusal();
    const spaces = await spacesOf(tx, [row]);
    if (spaces.get(row.id) !== input.spaceId) throw refusal();
    const target = laneOf(row);
    if (!target) throw refusal();
    if (row.status !== "failed" || row.deliveredAt !== null) return null;
    if (row.failureCode !== "retry_exhausted") {
      throw new ClientError(
        "CONFLICT",
        "This delivery cannot be retried.",
        "messaging_delivery_not_retryable",
      );
    }
    // Only a known failure goes back in line. Its previous handle belongs to the old attempt.
    const reopened = await tx.messagingOutbound.updateMany({
      where: {
        id: row.id,
        status: "failed",
        deliveredAt: null,
        failureCode: "retry_exhausted",
      },
      data: { status: "pending", claimedAt: null, providerHandle: null, failureCode: null },
    });
    if (reopened.count !== 1) return null;
    await deps.jobs.enqueueIn(
      tx,
      messagingSendJob(row.id, new Date(Date.now() + MESSAGING_SEND_BACKUP_MS)),
    );
    if (operator) {
      await recordAuditEventInTransaction(tx, {
        action: "messaging.delivery.resend",
        actor: { type: "user", id: operator },
        spaceId: input.spaceId,
        target: { type: "messaging_outbound", id: row.id },
      });
    }
    return target;
  });
  if (lane) await deps.send([lane]);
}

/** Policy-routed group sends keep their Space after the transcript is pruned. */
async function spacesOf(
  prisma: Prisma.TransactionClient,
  rows: readonly DeliveryRow[],
): Promise<Map<string, string>> {
  const identityIds = [...new Set(rows.flatMap((row) => (row.identityId ? [row.identityId] : [])))];
  const sourceIds = [
    ...new Set(rows.flatMap((row) => (row.sourceMessageId ? [row.sourceMessageId] : []))),
  ];
  const threadIds = [...new Set(rows.flatMap((row) => (row.threadId ? [row.threadId] : [])))];
  const groupConversationIds = [
    ...new Set(rows.flatMap((row) => (row.groupConversationId ? [row.groupConversationId] : []))),
  ];
  const [identities, sources, threads, groupConversations] = await Promise.all([
    identityIds.length
      ? prisma.messagingIdentity.findMany({
          where: { id: { in: identityIds } },
          select: { id: true, spaceId: true },
        })
      : [],
    sourceIds.length
      ? prisma.message.findMany({
          where: { id: { in: sourceIds } },
          select: { id: true, thread: { select: { spaceId: true } } },
        })
      : [],
    threadIds.length
      ? prisma.thread.findMany({
          where: { id: { in: threadIds } },
          select: { id: true, spaceId: true },
        })
      : [],
    groupConversationIds.length
      ? prisma.externalConversation.findMany({
          where: { id: { in: groupConversationIds }, groupMembershipId: { not: null } },
          select: { id: true, spaceId: true, conversationId: true },
        })
      : [],
  ]);
  const identitySpace = new Map(identities.map((row) => [row.id, row.spaceId]));
  const sourceSpace = new Map(sources.map((row) => [row.id, row.thread.spaceId]));
  const threadSpace = new Map(threads.map((row) => [row.id, row.spaceId]));
  const groupConversation = new Map(groupConversations.map((row) => [row.id, row]));
  const spaces = new Map<string, string>();
  for (const row of rows) {
    if (row.groupConversationId) {
      const origin = groupConversation.get(row.groupConversationId);
      if (origin && origin.conversationId === row.threadId) spaces.set(row.id, origin.spaceId);
      continue;
    }
    const spaceId =
      (row.identityId ? identitySpace.get(row.identityId) : undefined) ??
      (row.sourceMessageId ? sourceSpace.get(row.sourceMessageId) : undefined) ??
      (row.threadId ? threadSpace.get(row.threadId) : undefined);
    if (spaceId) spaces.set(row.id, spaceId);
  }
  return spaces;
}

function laneOf(row: { identityId: string | null; threadId: string | null }): OutboundLane | null {
  if (row.identityId) return { identityId: row.identityId };
  if (row.threadId) return { identityId: null, threadId: row.threadId };
  return null;
}
