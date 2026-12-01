export const CONVERSATION_TAKEOVER_STATUSES = [
  "bot_active",
  "waiting_human",
  "human_active",
  "bot_resuming",
  "closed",
] as const;

export type ConversationTakeoverStatus = (typeof CONVERSATION_TAKEOVER_STATUSES)[number];

export function isConversationTakeoverStatus(value: unknown): value is ConversationTakeoverStatus {
  return CONVERSATION_TAKEOVER_STATUSES.includes(value as ConversationTakeoverStatus);
}

/** A conversation's takeover fields, as stored. */
export interface ConversationTakeoverState {
  takeoverStatus: string;
  takeoverExpiresAt: Date | null;
}

/**
 * Whether the bot must stay silent. Only an active human takeover pauses it; a takeover that
 * passed its deadline does not, so a lapsed hand-over never silences the agent.
 */
export function takeoverPausesAgent(
  state: ConversationTakeoverState,
  now: Date = new Date(),
): boolean {
  if (state.takeoverStatus !== "human_active") return false;
  return state.takeoverExpiresAt === null || state.takeoverExpiresAt.getTime() > now.getTime();
}

/** A human takeover whose deadline passed is waiting for a person again. */
export function takeoverExpired(state: ConversationTakeoverState, now: Date = new Date()): boolean {
  return (
    state.takeoverStatus === "human_active" &&
    state.takeoverExpiresAt !== null &&
    state.takeoverExpiresAt.getTime() <= now.getTime()
  );
}

/** The state a lapsed takeover moves to; null when nothing needs moving. */
export function takeoverStatusAfterExpiry(
  state: ConversationTakeoverState,
  now: Date = new Date(),
): "waiting_human" | null {
  return takeoverExpired(state, now) ? "waiting_human" : null;
}
