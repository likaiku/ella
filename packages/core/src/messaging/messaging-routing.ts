import type { ChannelRoutingRule } from "@ella/contracts";
import { ChannelRoutingRulesSchema } from "@ella/contracts";

/** A stored policy, with its rules still unparsed: a policy is a row of user-shaped JSON. */
export interface ChannelRoutingPolicyRecord {
  id: string;
  connectionId: string | null;
  priority: number;
  enabled: boolean;
  version: number;
  rules: unknown;
}

export interface ChannelRoutingContext {
  /** The connection the message arrived on; null when the channel has none. */
  connectionId: string | null;
  text: string;
  at: Date;
  /** The conversation's takeover state, when it has one. */
  takeoverStatus?: string;
}

export type ChannelRoutingDecision =
  | { kind: "agent"; policyId: string; version: number; ruleIndex: number; botId: string }
  | { kind: "handoff"; policyId: string; version: number; ruleIndex: number }
  | { kind: "message"; policyId: string; version: number; ruleIndex: number; message: string };

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Local weekday and minute-of-day, or null for a zone this runtime cannot resolve. */
function localClock(at: Date, timeZone: string): { weekday: number; minutes: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
    const read = (type: string) => parts.find((part) => part.type === type)?.value;
    const weekday = WEEKDAYS[read("weekday") ?? ""];
    const hour = Number(read("hour"));
    const minute = Number(read("minute"));
    if (weekday === undefined || !Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    return { weekday, minutes: hour * 60 + minute };
  } catch {
    return null;
  }
}

function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

function insideBusinessHours(
  rule: Extract<ChannelRoutingRule, { kind: "business_hours" }>,
  at: Date,
): boolean {
  const clock = localClock(at, rule.timezone);
  if (!clock) return false;
  const start = minutesOf(rule.start);
  const end = minutesOf(rule.end);
  const previousDay = (clock.weekday + 6) % 7;
  if (start === end) return rule.days.includes(clock.weekday);
  if (start < end)
    return rule.days.includes(clock.weekday) && clock.minutes >= start && clock.minutes < end;
  // A window past midnight: its evening half belongs to the named day, its morning half to
  // the night that started on the previous named day.
  return (
    (rule.days.includes(clock.weekday) && clock.minutes >= start) ||
    (rule.days.includes(previousDay) && clock.minutes < end)
  );
}

function ruleMatches(rule: ChannelRoutingRule, context: ChannelRoutingContext): boolean {
  switch (rule.kind) {
    case "fixed_agent":
    case "default_agent":
    case "fallback":
      return true;
    case "connection":
      return context.connectionId !== null && context.connectionId === rule.connectionId;
    case "keyword": {
      const text = context.text.toLowerCase();
      return rule.keywords.some((keyword) => text.includes(keyword.toLowerCase()));
    }
    case "business_hours":
      return insideBusinessHours(rule, context.at);
    case "takeover_state":
      return rule.statuses.some((status) => status === context.takeoverStatus);
  }
}

function decisionFor(
  policy: ChannelRoutingPolicyRecord,
  rule: ChannelRoutingRule,
  ruleIndex: number,
): ChannelRoutingDecision {
  if (rule.kind === "fallback") {
    return rule.action === "message"
      ? {
          kind: "message",
          policyId: policy.id,
          version: policy.version,
          ruleIndex,
          message: rule.message ?? "",
        }
      : { kind: "handoff", policyId: policy.id, version: policy.version, ruleIndex };
  }
  // fallback and every agent rule carry a destination; the fallback branch returned above.
  return {
    kind: "agent",
    policyId: policy.id,
    version: policy.version,
    ruleIndex,
    botId: (rule as Exclude<ChannelRoutingRule, { kind: "fallback" }>).botId,
  };
}

/**
 * The first enabled matching rule of the highest-priority enabled policy. Lower `priority`
 * runs first; equal priorities break the tie by policy id so the same rows always decide the
 * same way. A policy whose stored rules no longer parse is skipped rather than failing the
 * inbound: a policy is an operator setting, not a reason to drop a message. Returns null when
 * nothing matches, leaving the caller's default or hand-off to apply.
 */
export function matchChannelRoutingPolicy(
  policies: readonly ChannelRoutingPolicyRecord[],
  context: ChannelRoutingContext,
): ChannelRoutingDecision | null {
  const ordered = policies
    .filter((policy) => policy.enabled)
    .sort((left, right) =>
      left.priority === right.priority
        ? left.id.localeCompare(right.id)
        : left.priority - right.priority,
    );
  for (const policy of ordered) {
    const parsed = ChannelRoutingRulesSchema.safeParse(policy.rules);
    if (!parsed.success) continue;
    for (const [ruleIndex, rule] of parsed.data.entries()) {
      if (!rule.enabled) continue;
      if (ruleMatches(rule, context)) return decisionFor(policy, rule, ruleIndex);
    }
  }
  return null;
}
