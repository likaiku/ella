import * as z from "zod";
import { Id } from "../ids.js";

/** The most rules one policy may hold; a policy is read on every inbound, so it stays small. */
export const CHANNEL_ROUTING_MAX_RULES = 50;

/** Conversation states a takeover rule may match. They mirror the conversation state machine. */
export const ChannelRoutingTakeoverStatusSchema = z.enum([
  "bot_active",
  "waiting_human",
  "human_active",
  "bot_resuming",
]);
export type ChannelRoutingTakeoverStatus = z.infer<typeof ChannelRoutingTakeoverStatusSchema>;

const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM in 24-hour time");

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const ruleEnabled = z.boolean().default(true);

/**
 * One routing rule. A rule matches or it does not; the first enabled matching rule of the
 * highest-priority enabled policy decides, so rule order is significant.
 */
export const ChannelRoutingRuleSchema = z.discriminatedUnion("kind", [
  /** Always matches: route to this agent. */
  z.object({ kind: z.literal("fixed_agent"), botId: Id, enabled: ruleEnabled }),
  /** Matches only messages arriving on one connection. */
  z.object({
    kind: z.literal("connection"),
    connectionId: z.string().trim().min(1).max(64),
    botId: Id,
    enabled: ruleEnabled,
  }),
  /** Matches when the message contains any of the keywords, case-insensitively. */
  z.object({
    kind: z.literal("keyword"),
    keywords: z.array(z.string().trim().min(1).max(64)).min(1).max(20),
    botId: Id,
    enabled: ruleEnabled,
  }),
  /** Matches inside the configured local business hours; a window may wrap past midnight. */
  z.object({
    kind: z.literal("business_hours"),
    timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "Use an IANA time zone"),
    /** 0 is Sunday, 6 is Saturday. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    start: TimeOfDaySchema,
    end: TimeOfDaySchema,
    botId: Id,
    enabled: ruleEnabled,
  }),
  /** Matches while the conversation is in any of the listed takeover states. */
  z.object({
    kind: z.literal("takeover_state"),
    statuses: z.array(ChannelRoutingTakeoverStatusSchema).min(1).max(4),
    botId: Id,
    enabled: ruleEnabled,
  }),
  /** Always matches: the policy's default agent, normally last. */
  z.object({ kind: z.literal("default_agent"), botId: Id, enabled: ruleEnabled }),
  /** Always matches: hand the conversation to a person or answer with a fixed message. */
  z
    .object({
      kind: z.literal("fallback"),
      action: z.enum(["handoff", "message"]),
      message: z.string().trim().min(1).max(2000).optional(),
      enabled: ruleEnabled,
    })
    .refine((rule) => rule.action !== "message" || rule.message !== undefined, {
      message: "A message fallback needs its text",
      path: ["message"],
    }),
]);
export type ChannelRoutingRule = z.infer<typeof ChannelRoutingRuleSchema>;

export const ChannelRoutingRulesSchema = z
  .array(ChannelRoutingRuleSchema)
  .max(CHANNEL_ROUTING_MAX_RULES);

export const ChannelRoutingPolicySchema = z.object({
  id: Id,
  /** Restricts the policy to one connection; null applies to every connection in the Space. */
  connectionId: z.string().nullable(),
  /** Lower runs first. */
  priority: z.number().int().min(0).max(10_000),
  enabled: z.boolean(),
  /** The current rules' version; every change appends an immutable version. */
  version: z.number().int().positive(),
  rules: z.array(ChannelRoutingRuleSchema),
});
export type ChannelRoutingPolicy = z.infer<typeof ChannelRoutingPolicySchema>;

export const ChannelRoutingPolicyVersionSchema = z.object({
  version: z.number().int().positive(),
  rules: z.array(ChannelRoutingRuleSchema),
  createdAt: z.string(),
});
export type ChannelRoutingPolicyVersion = z.infer<typeof ChannelRoutingPolicyVersionSchema>;

export const ChannelRoutingPolicySaveInputSchema = z.object({
  /** Omitted when creating a policy. */
  policyId: Id.optional(),
  connectionId: z.string().trim().min(1).max(64).nullable().optional(),
  priority: z.number().int().min(0).max(10_000),
  enabled: z.boolean().default(true),
  rules: z.array(ChannelRoutingRuleSchema).min(1).max(CHANNEL_ROUTING_MAX_RULES),
});
export type ChannelRoutingPolicySaveInput = z.infer<typeof ChannelRoutingPolicySaveInputSchema>;

export const InboundRoutingFailureReasonSchema = z.enum([
  "routing_unmatched",
  "routing_unavailable",
]);
export type InboundRoutingFailureReason = z.infer<typeof InboundRoutingFailureReasonSchema>;

export const InboundRoutingFailureListInputSchema = z.object({
  cursor: Id.optional(),
  limit: z.number().int().min(1).max(50).default(25),
});
export type InboundRoutingFailureListInput = z.infer<typeof InboundRoutingFailureListInputSchema>;

export const InboundRoutingFailurePageSchema = z.object({
  items: z.array(
    z.object({
      id: Id,
      conversationId: Id,
      conversationName: z.string().nullable(),
      provider: z.string(),
      reason: InboundRoutingFailureReasonSchema,
      failedAt: z.iso.datetime(),
      policyVersion: z.number().int().positive().nullable(),
    }),
  ),
  nextCursor: Id.nullable(),
});
export type InboundRoutingFailurePage = z.infer<typeof InboundRoutingFailurePageSchema>;
