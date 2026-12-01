import * as z from "zod";
import { Id } from "../ids.js";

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

export const ConversationTakeoverInputSchema = z.object({
  conversationId: Id,
});

export const ConversationReleaseInputSchema = z.object({
  conversationId: Id,
  /** Handed to the agent as the opening context of its resumed turn. */
  summary: z.string().trim().min(1).max(4000).optional(),
});
export type ConversationReleaseInput = z.infer<typeof ConversationReleaseInputSchema>;
