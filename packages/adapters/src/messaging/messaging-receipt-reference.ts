import { createHmac, timingSafeEqual } from "node:crypto";
import type { MessagingDeliveryAttempt } from "@ella/adapter-kit";

function receiptMac(secret: string, key: string, source: string, address: string): Buffer {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["ella:messaging-receipt", key, source, address]))
    .digest();
}

/** Carry the original outbox claim through a channel's signed delivery callback. */
export function signMessagingReceipt(
  secret: string,
  source: string,
  attempt: MessagingDeliveryAttempt,
): string {
  const key = `${attempt.id}.${attempt.claimedAt.getTime()}`;
  return `${key}.${receiptMac(secret, key, source, attempt.address).toString("hex")}`;
}

export function verifyMessagingReceipt(
  secret: string,
  source: string,
  address: string,
  reference: string,
): MessagingDeliveryAttempt | undefined {
  const parsed = /^([\w-]{1,128})\.(\d{13})\.([a-f\d]{64})$/.exec(reference);
  if (!parsed) return undefined;
  const [, id, sentAt, mac] = parsed;
  if (
    !timingSafeEqual(
      Buffer.from(mac!, "hex"),
      receiptMac(secret, `${id}.${sentAt}`, source, address),
    )
  )
    return undefined;
  return { id: id!, claimedAt: new Date(Number(sentAt)), address };
}
