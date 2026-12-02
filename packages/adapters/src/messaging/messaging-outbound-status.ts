import type { MessagingOutboundStatus } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { providerOfThreadId } from "./chat-sdk-surface.js";

/** Apply a verified receipt to the provider's own attempt. Delivery takes precedence over failure. */
export async function applyMessagingOutboundStatus(
  prisma: PrismaClient,
  event: MessagingOutboundStatus,
): Promise<void> {
  const delivered = event.status === "DELIVERED" || event.status === "READ";
  const failed = ["ERROR", "DECLINED", "FAILED"].includes(event.status);
  // The send already records provider acceptance. A later SENT receipt can't undo a failure.
  if ((!delivered && !failed) || !event.handle) return;

  const eligible = {
    providerHandle: event.handle,
    deliveredAt: null,
    status: { in: delivered ? ["sent", "failed"] : ["sent"] },
  };
  const rows = await prisma.messagingOutbound.findMany({
    where: eligible,
    select: { id: true, identityId: true, threadId: true },
  });
  const identityIds = rows.flatMap((row) => (row.identityId ? [row.identityId] : []));
  const identities = identityIds.length
    ? await prisma.messagingIdentity.findMany({
        where: { id: { in: identityIds }, provider: event.provider },
        select: { id: true },
      })
    : [];
  const ownIdentities = new Set(identities.map((identity) => identity.id));
  const matching = rows.filter((row) =>
    row.identityId
      ? ownIdentities.has(row.identityId)
      : row.threadId && providerOfThreadId(row.threadId) === event.provider,
  );
  if (matching.length === 0) return;
  await prisma.messagingOutbound.updateMany({
    where: { ...eligible, id: { in: matching.map((row) => row.id) } },
    data: delivered ? { status: "sent", deliveredAt: new Date() } : { status: "failed" },
  });
}
