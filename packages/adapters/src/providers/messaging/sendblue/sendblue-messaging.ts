import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { MessagingDeliveryAttempt, MessagingOutboundStatus } from "@ella/adapter-kit";
import type { SendblueAdapterConfig, SendblueThreadId } from "chat-adapter-sendblue";
import { lazyChatAdapter } from "../../../messaging/lazy-chat-adapter.js";
import {
  asRecord,
  defineMessagingPlatform,
  MESSAGING_SEND_TIMEOUT_MS,
  stringField,
} from "../../../messaging/messaging-platform-descriptor.js";

export const sendblueMessaging = defineMessagingPlatform({
  env: {
    sendblueApiKeyId: { name: "SENDBLUE_API_KEY_ID", required: true },
    sendblueApiSecret: { name: "SENDBLUE_API_SECRET", required: true },
    sendblueSigningSecret: { name: "SENDBLUE_SIGNING_SECRET", required: true },
    sendbluePhoneNumber: { name: "SENDBLUE_PHONE_NUMBER", required: true },
  },
  mount(env, options) {
    const lineNumber = env.sendbluePhoneNumber;
    const signingSecret = env.sendblueSigningSecret;
    const attempts = new AsyncLocalStorage<MessagingDeliveryAttempt>();
    // Delivery callbacks need a public HTTPS origin.
    const statusCallbackUrl = options.apiUrl?.startsWith("https://")
      ? new URL("/api/v1/messaging/webhook/sendblue", options.apiUrl)
      : undefined;
    let ConnectionTimeoutError: (new (...args: never[]) => Error) | undefined;
    const config: SendblueAdapterConfig = {
      apiKey: env.sendblueApiKeyId,
      apiSecret: env.sendblueApiSecret,
      defaultFromNumber: lineNumber,
      webhookSecret: signingSecret,
      allowedServices: ["iMessage", "SMS", "RCS"],
      get statusCallbackUrl() {
        const attempt = attempts.getStore();
        if (!statusCallbackUrl || !attempt)
          return statusCallbackUrl?.href ?? process.env.SENDBLUE_STATUS_CALLBACK_URL;
        const callback = new URL(statusCallbackUrl);
        const key = `${attempt.id}.${attempt.claimedAt.getTime()}`;
        const mac = receiptMac(signingSecret, key, lineNumber, attempt.address).toString("hex");
        callback.searchParams.set("attempt", `${key}.${mac}`);
        return callback.href;
      },
    };
    // chat@4.39 derives thread.isDM solely from the optional Adapter.isDM
    // hook, and chat-adapter-sendblue@0.2.0 omits it — without this every
    // 1:1 message would route as a group. Derive it from the thread id.
    const isDM = (threadId: string) => !decodeSendblueThreadId(threadId).groupId;
    const adapter = lazyChatAdapter(
      "sendblue",
      async () => {
        // The factory snapshots the URL, while the adapter reads it for each send.
        const { SendblueAdapter } = await import("chat-adapter-sendblue");
        const sendblue = new SendblueAdapter(config);
        const sdk = sendblue.getSdk();
        ConnectionTimeoutError = (
          sdk.constructor as { APIConnectionTimeoutError?: typeof ConnectionTimeoutError }
        ).APIConnectionTimeoutError;
        // The SDK's own retries (twice, no idempotency key) would duplicate
        // texts and stall the outbox drain; the outbox owns retries instead.
        Object.assign(sendblue, {
          isDM,
          sdk: sdk.withOptions({
            maxRetries: 0,
            timeout: MESSAGING_SEND_TIMEOUT_MS,
            ...options.sendblueTransport,
          }),
        });
        return sendblue;
      },
      { encodeThreadId: encodeSendblueThreadId, decodeThreadId: decodeSendblueThreadId, isDM },
    );
    return {
      provider: "sendblue",
      capabilities: {
        direct: true,
        groups: true,
        receipt: "typing",
        ...(statusCallbackUrl ? { correlatedStatus: true } : {}),
      },
      adapter,
      address: lineNumber,
      directThreadId: (address) =>
        encodeSendblueThreadId({ fromNumber: lineNumber, contactNumber: address }),
      peekStatuses: (payload, url) => statusWithAttempt(payload, url, lineNumber, signingSecret),
      withStatusCallback: statusCallbackUrl
        ? (attempt, send) => attempts.run(attempt, send)
        : undefined,
      isUnconfirmedSendError: (error) =>
        ConnectionTimeoutError !== undefined && error instanceof ConnectionTimeoutError,
      participants: (raw) => sendblueParticipants(raw, lineNumber),
      rosterAt: (raw) => sendblueRosterAt(raw),
      channelName: (raw) => sendblueGroupName(raw),
      transport: (raw) => sendblueTransport(raw),
    };
  },
});

function receiptMac(secret: string, key: string, line: string, address: string): Buffer {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["ella:messaging-receipt", key, line, address]))
    .digest();
}

function statusWithAttempt(
  payload: unknown,
  url: URL,
  line: string,
  signingSecret: string,
): MessagingOutboundStatus[] {
  const statuses = parseSendblueStatuses(payload);
  const reference = url.searchParams.get("attempt");
  if (reference === null || !statuses.length) return statuses;
  const body = asRecord(payload);
  const address = body && stringField(body, "to_number");
  const parsed = /^([\w-]{1,128})\.(\d{13})\.([a-f\d]{64})$/.exec(reference);
  if (!address || body?.from_number !== line || !parsed) return [];
  const [, id, sentAt, mac] = parsed;
  if (
    !timingSafeEqual(
      Buffer.from(mac!, "hex"),
      receiptMac(signingSecret, `${id}.${sentAt}`, line, address),
    )
  )
    return [];
  const attempt = { id: id!, claimedAt: new Date(Number(sentAt)), address };
  return statuses.map((status) => ({ ...status, attempt }));
}

/** chat-adapter-sendblue's thread ids, available before its module loads. */
function encodeSendblueThreadId({ fromNumber, contactNumber, groupId }: SendblueThreadId): string {
  const from = Buffer.from(fromNumber).toString("base64url");
  if (groupId) return `sendblue:${from}:g:${Buffer.from(groupId).toString("base64url")}`;
  return `sendblue:${from}:${Buffer.from(contactNumber ?? "").toString("base64url")}`;
}

function decodeSendblueThreadId(threadId: string): SendblueThreadId {
  const [prefix, from, rest, group] = threadId.split(":");
  if (prefix !== "sendblue" || from === undefined || rest === undefined) {
    throw new Error(`Invalid Sendblue thread ID: ${threadId}`);
  }
  const fromNumber = Buffer.from(from, "base64url").toString();
  return rest === "g" && group
    ? { fromNumber, groupId: Buffer.from(group, "base64url").toString() }
    : { fromNumber, contactNumber: Buffer.from(rest, "base64url").toString() };
}

/** Sendblue reports outbound delivery as webhooks the Chat SDK ignores. */
export function parseSendblueStatuses(payload: unknown): MessagingOutboundStatus[] {
  const body = asRecord(payload);
  const handle = body && stringField(body, "message_handle");
  if (body?.is_outbound !== true || !handle) return [];
  return [
    { type: "status", provider: "sendblue", handle, status: stringField(body, "status") ?? "" },
  ];
}

function sendblueParticipants(raw: unknown, lineNumber: string): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  const participants = (raw as { participants?: unknown }).participants;
  if (!Array.isArray(participants)) return [];
  return participants.filter(
    (entry): entry is string => typeof entry === "string" && entry !== lineNumber,
  );
}

/** When Sendblue says the roster was current: the message's send time. */
function sendblueRosterAt(raw: unknown): Date | null {
  if (typeof raw !== "object" || raw === null) return null;
  const sent = (raw as { date_sent?: unknown }).date_sent;
  if (typeof sent !== "string") return null;
  const at = new Date(sent);
  return Number.isNaN(at.getTime()) ? null : at;
}

function sendblueGroupName(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const name = (raw as { group_display_name?: unknown }).group_display_name;
  return typeof name === "string" && name ? name : null;
}

function sendblueTransport(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const service = (raw as { service?: unknown }).service;
  return service === "iMessage" || service === "SMS" || service === "RCS" ? service : null;
}
