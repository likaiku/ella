import type { JobPublisher } from "@ella/adapter-kit";
import { messagingSendJob } from "@ella/adapter-kit";
import type { MessagingFailedDelivery } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { Prisma, PrismaClient } from "@ella/db";
import { runAsSystem } from "@ella/db";
import type { OutboundLane } from "./messaging-delivery.js";
import { MESSAGING_SEND_BACKUP_MS } from "./messaging-delivery.js";

/** How many failed deliveries one read returns. */
export const FAILED_DELIVERY_LIMIT = 20;

/** How many of the newest failed rows one read looks at before it filters to the caller's Space. */
const FAILED_DELIVERY_SCAN = 200;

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

type FailedRow = {
  id: string;
  kind: string;
  identityId: string | null;
  threadId: string | null;
  updatedAt: Date;
};

const FAILED_ROW = {
  id: true,
  kind: true,
  identityId: true,
  threadId: true,
  updatedAt: true,
} as const;

/**
 * Chat replies that could not be delivered, and sending one again. An outbound row belongs to no
 * Space of its own: its conversation does, through the linked account or the thread it was posted
 * to, so every answer here resolves that conversation first and answers an unknown or other
 * Space's row as not found.
 */
export function createFailedDeliveries(deps: FailedDeliveriesDeps) {
  return {
    list: (input: { spaceId: string }): Promise<MessagingFailedDelivery[]> =>
      runAsSystem("list chat replies that could not be delivered", () => list(deps, input.spaceId)),
    resend: (input: { spaceId: string; id: string }): Promise<void> =>
      runAsSystem("send a chat reply again", () => resend(deps, input)),
  };
}

export type FailedDeliveries = ReturnType<typeof createFailedDeliveries>;

function refusal(): ClientError {
  return new ClientError("NOT_FOUND", "Message not found.", "messaging_delivery_not_found");
}

async function list(
  deps: FailedDeliveriesDeps,
  spaceId: string,
): Promise<MessagingFailedDelivery[]> {
  const rows = await deps.prisma.messagingOutbound.findMany({
    where: { status: "failed", deliveredAt: null },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: FAILED_DELIVERY_SCAN,
    select: FAILED_ROW,
  });
  const spaces = await spacesOf(deps.prisma, rows);
  const failed: MessagingFailedDelivery[] = [];
  for (const row of rows) {
    const kind = KIND[row.kind];
    // A row this release does not know is left for the release that recorded it.
    if (!kind || spaces.get(row.id) !== spaceId) continue;
    failed.push({ id: row.id, kind, failedAt: row.updatedAt.toISOString() });
    if (failed.length === FAILED_DELIVERY_LIMIT) break;
  }
  return failed;
}

async function resend(
  deps: FailedDeliveriesDeps,
  input: { spaceId: string; id: string },
): Promise<void> {
  const lane = await deps.prisma.$transaction(async (tx) => {
    const row = await tx.messagingOutbound.findUnique({
      where: { id: input.id },
      select: FAILED_ROW,
    });
    if (!row) throw refusal();
    const spaces = await spacesOf(tx, [row]);
    if (spaces.get(row.id) !== input.spaceId) throw refusal();
    const target = laneOf(row);
    if (!target) throw refusal();
    // Only a known failure goes back in line. Its previous handle belongs to the old attempt.
    const reopened = await tx.messagingOutbound.updateMany({
      where: { id: row.id, status: "failed", deliveredAt: null },
      data: { status: "pending", claimedAt: null, providerHandle: null },
    });
    if (reopened.count !== 1) return null;
    await deps.jobs.enqueueIn(
      tx,
      messagingSendJob(row.id, new Date(Date.now() + MESSAGING_SEND_BACKUP_MS)),
    );
    return target;
  });
  if (lane) await deps.send([lane]);
}

/** Each row's conversation Space: the linked account's, the group channel's, or the thread's. */
async function spacesOf(
  prisma: Prisma.TransactionClient,
  rows: readonly FailedRow[],
): Promise<Map<string, string>> {
  const identityIds = [...new Set(rows.flatMap((row) => (row.identityId ? [row.identityId] : [])))];
  const threadIds = [...new Set(rows.flatMap((row) => (row.threadId ? [row.threadId] : [])))];
  const [identities, channels, threads] = await Promise.all([
    identityIds.length
      ? prisma.messagingIdentity.findMany({
          where: { id: { in: identityIds } },
          select: { id: true, spaceId: true },
        })
      : [],
    threadIds.length
      ? prisma.messagingChannel.findMany({
          where: { threadId: { in: threadIds } },
          select: { threadId: true, spaceId: true },
        })
      : [],
    threadIds.length
      ? prisma.thread.findMany({
          where: { id: { in: threadIds } },
          select: { id: true, spaceId: true },
        })
      : [],
  ]);
  const identitySpace = new Map(identities.map((row) => [row.id, row.spaceId]));
  const threadSpace = new Map(threads.map((row) => [row.id, row.spaceId]));
  for (const channel of channels) threadSpace.set(channel.threadId, channel.spaceId);
  const spaces = new Map<string, string>();
  for (const row of rows) {
    const spaceId =
      (row.identityId ? identitySpace.get(row.identityId) : undefined) ??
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
