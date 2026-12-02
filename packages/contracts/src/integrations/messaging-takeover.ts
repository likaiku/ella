import * as z from "zod";
import { Id } from "../ids.js";
import { WIDGET_MESSAGE_MAX_CHARS } from "./messaging.js";

/** The conversation hand-over state machine. Only `human_active` pauses the bot. */
export const ConversationTakeoverStatusSchema = z.enum([
  "bot_active",
  "waiting_human",
  "human_active",
  "bot_resuming",
  "closed",
]);
export type ConversationTakeoverStatus = z.infer<typeof ConversationTakeoverStatusSchema>;

export const ConversationTakeoverSchema = z.object({
  conversationId: Id,
  status: ConversationTakeoverStatusSchema,
  /** The person answering right now; null when no one holds the conversation. */
  takeoverUserId: Id.nullable(),
  takeoverStartedAt: z.string().nullable(),
  /** When a lapsed takeover goes back to `waiting_human`. */
  takeoverExpiresAt: z.string().nullable(),
});
export type ConversationTakeover = z.infer<typeof ConversationTakeoverSchema>;

export const ConversationRefInputSchema = z.object({
  conversationId: Id,
});

export const ConversationTakeoverReasonSchema = z.enum([
  "person_requested",
  "bot_needs_help",
  "operator_decision",
]);
export type ConversationTakeoverReason = z.infer<typeof ConversationTakeoverReasonSchema>;

export const TAKEOVER_RELEASE_NONCE_PREFIX = "takeover-release:";

export const ConversationTakeoverInputSchema = ConversationRefInputSchema.extend({
  reasonCode: ConversationTakeoverReasonSchema.optional(),
});

export const ConversationTransferInputSchema = ConversationRefInputSchema.extend({
  expectedTakeoverUserId: Id,
  recipientUserId: Id,
});
export type ConversationTransferInput = z.infer<typeof ConversationTransferInputSchema>;

export const ConversationTransferOptionsSchema = z.object({
  expectedTakeoverUserId: Id,
  recipients: z.array(z.object({ userId: Id, name: z.string() })),
});
export type ConversationTransferOptions = z.infer<typeof ConversationTransferOptionsSchema>;

export const ConversationReplyInputSchema = ConversationRefInputSchema.extend({
  clientNonce: z.uuid(),
  content: z.string().trim().min(1).max(WIDGET_MESSAGE_MAX_CHARS),
  /** Reuse the team-chat message shown when the operator opened the reply. */
  replyToMessageId: Id.optional(),
});
export type ConversationReplyInput = z.infer<typeof ConversationReplyInputSchema>;

export const ConversationReleaseInputSchema = ConversationRefInputSchema.extend({
  /** Handed to the agent as the opening context of its resumed turn. */
  summary: z.string().trim().min(1).max(4000).optional(),
});
export type ConversationReleaseInput = z.infer<typeof ConversationReleaseInputSchema>;

/** One conversation as the hand-over workbench lists it: names, not ids, reach the reader. */
export const MessagingConversationSummarySchema = z.object({
  id: Id,
  provider: z.string(),
  name: z.string().nullable(),
  botId: Id,
  botName: z.string(),
  takeoverStatus: ConversationTakeoverStatusSchema,
  takeoverExpiresAt: z.string().nullable(),
  lastMessageAt: z.string().nullable(),
  canTakeOver: z.boolean().optional(),
  canTransfer: z.boolean().optional(),
  canRelease: z.boolean().optional(),
  canReply: z.boolean().optional(),
  lastMessagePreview: z.string().optional(),
  replyToMessageId: Id.optional(),
});
export type MessagingConversationSummary = z.infer<typeof MessagingConversationSummarySchema>;

export const MessagingConversationListSchema = z.object({
  conversations: z.array(MessagingConversationSummarySchema),
});
export type MessagingConversationList = z.infer<typeof MessagingConversationListSchema>;

export const MessagingStatsSchema = z.object({
  /** The trailing window the counts cover. */
  windowDays: z.number().int().positive(),
  inbound: z.number().int().nonnegative(),
  outbound: z.number().int().nonnegative(),
  /** Mean seconds from a message to the bot's reply inside the window; null without replies. */
  averageResponseSeconds: z.number().nonnegative().nullable(),
});
export type MessagingStats = z.infer<typeof MessagingStatsSchema>;
