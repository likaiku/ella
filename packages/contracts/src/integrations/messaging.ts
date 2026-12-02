import * as z from "zod";
import { Id } from "../ids.js";

/** The most pages one widget may be embedded on; each is matched exactly, never by suffix. */
export const WIDGET_MAX_ORIGINS = 20;
export const WIDGET_CONNECTION_PROVIDER = "web_widget";
export const WIDGET_MESSAGE_MAX_CHARS = 4_000;

/** Reserved for messages written through the public visitor and authorized operator endpoints. */
export const WIDGET_VISITOR_NONCE_PREFIX = "widget:";
export const WIDGET_OPERATOR_NONCE_PREFIX = "widget-operator:";

/**
 * A bot's embeddable chat, reached from a browser rather than a chat platform. `connectionId` is
 * the public half: the page carries it, and the origin allowlist decides who may use it.
 */
export const WidgetConnectionSchema = z.object({
  connectionId: Id,
  botId: Id,
  /** Scheme plus host plus port, exactly as a browser sends it; empty means not embedded. */
  origins: z.array(z.string()),
});
export type WidgetConnection = z.infer<typeof WidgetConnectionSchema>;

export const MessagingDeliveryFailureCodeSchema = z.enum([
  "destination_unavailable",
  "permanent_refusal",
  "retry_exhausted",
  "provider_refused",
]);
export type MessagingDeliveryFailureCode = z.infer<typeof MessagingDeliveryFailureCodeSchema>;

/** A failed reply's delivery metadata. */
export const MessagingFailedDeliverySchema = z.object({
  id: Id,
  kind: z.enum(["direct", "group", "team"]),
  /** When the send last changed state, which is when it failed. */
  failedAt: z.string(),
  failureCode: MessagingDeliveryFailureCodeSchema.optional(),
  canRetry: z.boolean().optional(),
});
export type MessagingFailedDelivery = z.infer<typeof MessagingFailedDeliverySchema>;

export const MessagingUnconfirmedDeliverySchema = MessagingFailedDeliverySchema.omit({
  failedAt: true,
  failureCode: true,
  canRetry: true,
}).extend({ updatedAt: z.string() });

export const MessagingLinkedIdentitySchema = z.object({
  id: Id,
  provider: z.string(),
  address: z.string(),
  botId: Id,
  botName: z.string(),
});

export const MessagingConnectionStatusSchema = z.enum(["active", "disabled"]);
export const MessagingConnectionHealthStatusSchema = z.enum(["healthy", "unhealthy", "unknown"]);
const MessagingConnectionReasonSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .max(64)
  .nullable();

export const MessagingInstallationSummarySchema = z.object({
  id: Id,
  provider: z.string(),
  workspaceName: z.string(),
  botId: Id,
  botName: z.string().optional(),
  status: MessagingConnectionStatusSchema,
  healthStatus: MessagingConnectionHealthStatusSchema,
  healthCheckedAt: z.string().nullable(),
});
export type MessagingInstallationSummary = z.infer<typeof MessagingInstallationSummarySchema>;

export const MessagingInstallationHealthSchema = z.object({
  healthStatus: MessagingConnectionHealthStatusSchema,
  /** A stable safe code from this check; no provider message or credential material. */
  healthReason: MessagingConnectionReasonSchema,
  healthCheckedAt: z.string(),
});
export type MessagingInstallationHealth = z.infer<typeof MessagingInstallationHealthSchema>;
export const MessagingInstallationsStatusSchema = z.object({
  available: z.boolean(),
  /** A teammate's workspace in this space accepts the user's personal DM link. */
  personalLinkAvailable: z.boolean().optional(),
  installations: z.array(MessagingInstallationSummarySchema),
});
export type MessagingInstallationsStatus = z.infer<typeof MessagingInstallationsStatusSchema>;

export const MessagingStatusSchema = z.object({
  enabled: z.boolean(),
  /** Messaging platforms mounted on this deployment (sendblue, slack, …). */
  providers: z.array(z.string()),
  /** Where to send a link code, by provider, for platforms reached through one line. */
  addresses: z.record(z.string(), z.string()).optional(),
  /** True when unknown senders auto-provision their own accounts. */
  openSignup: z.boolean(),
  /** The caller's linked chat apps, one entry per (provider, address). */
  identities: z.array(MessagingLinkedIdentitySchema),
});
export type MessagingStatus = z.infer<typeof MessagingStatusSchema>;

export const MessagingChannelMembershipSchema = z.object({
  /** One row per linked identity: the same group can hold two of the caller's. */
  id: Id,
  channelId: Id,
  /** Which of the caller's linked chat apps this membership belongs to. */
  identityId: Id,
  provider: z.string(),
  name: z.string().nullable(),
  status: z.enum(["invited", "approved", "declined", "left"]),
  memberCount: z.number().int().nonnegative(),
});
export type MessagingChannelMembership = z.infer<typeof MessagingChannelMembershipSchema>;

export const MessagingAgentConnectionSchema = z.object({
  id: Id,
  /** The caller's own bot on this connection. */
  botId: Id,
  peerBotName: z.string(),
  peerOwnerLabel: z.string(),
  status: z.enum(["pending", "approved", "declined", "revoked"]),
  /** true when the caller's bot is the target (only the target can respond). */
  incoming: z.boolean(),
});
export type MessagingAgentConnection = z.infer<typeof MessagingAgentConnectionSchema>;
