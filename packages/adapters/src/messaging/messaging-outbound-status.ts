import type { JobPublisher, MessagingOutboundStatus } from "@ella/adapter-kit";
import { messagingSendJobKey } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { providerOfThreadId } from "./chat-sdk-surface.js";
import { lockLane } from "./messaging-delivery.js";

/** Apply a verified receipt to the provider's own attempt. Delivery takes precedence over failure. */
export async function applyMessagingOutboundStatus(
  prisma: PrismaClient,
  event: MessagingOutboundStatus,
  jobs?: Pick<JobPublisher, "cancelIn">,
): Promise<void> {
  if (!event.handle) return;
  const delivered = event.status === "DELIVERED" || event.status === "READ";
  const rejected = event.status === "DECLINED" || event.status === "FAILED";
  if (event.attempt && (delivered || event.status === "SENT" || rejected)) {
    if (await reconcileAttempt(prisma, event, event.attempt, delivered, jobs)) return;
  }
  const failed = rejected || event.status === "ERROR";
  // The send already records provider acceptance. A later SENT receipt can't undo a failure.
  if (!delivered && !failed) return;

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
    data: delivered
      ? { status: "sent", deliveredAt: new Date(), failureCode: null }
      : { status: "failed", failureCode: "provider_refused" },
  });
}

/** Correlation is needed only until the attempt has an upstream ID. */
async function reconcileAttempt(
  prisma: PrismaClient,
  event: MessagingOutboundStatus,
  attempt: NonNullable<MessagingOutboundStatus["attempt"]>,
  delivered: boolean,
  jobs: Pick<JobPublisher, "cancelIn"> | undefined,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const where = {
      id: attempt.id,
      kind: "dm",
      claimedAt: attempt.claimedAt,
      providerHandle: null,
      status: { in: ["sent", "unknown"] },
    };
    const row = await tx.messagingOutbound.findUnique({
      where,
      select: { identityId: true },
    });
    if (!row?.identityId) return false;
    await lockLane(tx, { identityId: row.identityId });
    const identity = await tx.messagingIdentity.findUnique({
      where: { id: row.identityId, provider: event.provider, address: attempt.address },
      select: { id: true },
    });
    if (!identity) return false;
    const declined = !delivered && event.status !== "SENT";
    const reconciled = await tx.messagingOutbound.updateMany({
      where: { ...where, identityId: identity.id },
      data: {
        providerHandle: event.handle,
        claimedAt: null,
        status: declined ? "failed" : "sent",
        failureCode: declined ? "provider_refused" : null,
        ...(delivered ? { deliveredAt: new Date() } : {}),
      },
    });
    if (!reconciled.count) return false;
    if (!declined) {
      await tx.messagingIdentity.updateMany({
        where: { id: identity.id },
        data: { outboundSinceInbound: { increment: 1 } },
      });
    }
    await jobs?.cancelIn(tx, messagingSendJobKey(attempt.id));
    return true;
  });
}
