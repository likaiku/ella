import { isRunWaitingOnUser, isRunWorking } from "../runs/run-state.js";

/**
 * How a bot's avatar reads at a glance, matching the behaviours a bot avatar is expected
 * to show: busy bots work with pulsing dots, paused bots hold a single dot, a failed turn
 * shakes its head once, and a long-resting bot sleeps with its eyes shut and a rising “z”.
 */
export type AvatarPresence = "idle" | "working" | "waiting" | "failed" | "asleep";

/** A bot that has done nothing for this long is asleep. */
export const AVATAR_SLEEP_AFTER_MS = 20 * 60 * 1000;
/** How long the failed head-shake lasts. */
export const AVATAR_FAILED_SHAKE_SECONDS = 0.9;
/** How many dots a presence shows beside the avatar. */
export const AVATAR_PRESENCE_DOTS = {
  working: 3,
  waiting: 1,
  idle: 0,
  failed: 0,
  asleep: 0,
} as const;

export function avatarPresence(input: {
  status?: string | null;
  /** When the bot last did anything. Omit it and a resting bot stays awake. */
  lastActiveAt?: number | null;
  now?: number;
  sleepAfterMs?: number;
}): AvatarPresence {
  const { status, lastActiveAt, now = Date.now(), sleepAfterMs = AVATAR_SLEEP_AFTER_MS } = input;
  if (status === "failed") return "failed";
  if (isRunWaitingOnUser(status)) return "waiting";
  if (isRunWorking(status)) return "working";
  if (lastActiveAt != null && now - lastActiveAt >= sleepAfterMs) return "asleep";
  return "idle";
}

/** How many felt dots sit beside an avatar in `presence`. */
export function avatarPresenceDotCount(presence: AvatarPresence): number {
  return AVATAR_PRESENCE_DOTS[presence];
}

export interface AvatarPresenceDotFrame {
  /** 0–1; the leading dot is fully opaque. */
  opacity: number;
  scale: number;
  /** Upward offset, in dots' radii. */
  lift: number;
}

/**
 * Dot `index` of `count` at `seconds`: a slow pulse for a waiting bot's single dot, and a
 * wave passing along the row for a working bot's three.
 */
export function avatarPresenceDot(
  index: number,
  count: number,
  seconds: number,
): AvatarPresenceDotFrame {
  "worklet";
  const period = count > 1 ? 1.15 : 2.4;
  const lag = (index / Math.max(count, 1)) * 0.28;
  const phase = (((seconds / period - lag) % 1) + 1) % 1;
  const wave = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2);
  if (count <= 1) {
    return { opacity: 0.38 + 0.32 * wave, scale: 0.92 + 0.08 * wave, lift: 0 };
  }
  return { opacity: 0.35 + 0.65 * wave, scale: 0.82 + 0.18 * wave, lift: -1.6 * wave };
}

/**
 * The single “no” shake after a failed turn: a damped sideways turn over
 * `AVATAR_FAILED_SHAKE_SECONDS`, returning to rest.
 */
export function avatarFailedShake(seconds: number): { rotate: number; translateX: number } {
  "worklet";
  const progress = Math.min(Math.max(seconds / AVATAR_FAILED_SHAKE_SECONDS, 0), 1);
  const decay = (1 - progress) ** 2;
  const wave = Math.sin(progress * Math.PI * 6);
  return { rotate: 7 * wave * decay, translateX: 1.5 * wave * decay };
}

export interface AvatarSleepZFrame {
  opacity: number;
  /** Offsets as fractions of the avatar's size. */
  x: number;
  y: number;
  scale: number;
}

/** One rising “z” of a sleeping avatar at `seconds`, `index` 0 the nearest. */
export function avatarSleepZ(seconds: number, index = 0): AvatarSleepZFrame {
  "worklet";
  const period = 3.2;
  const phase = (((seconds / period - index * 0.3) % 1) + 1) % 1;
  const rise = phase;
  return {
    opacity: Math.sin(Math.PI * Math.min(phase * 1.25, 1)) * (index === 0 ? 0.9 : 0.65),
    x: 0.05 + index * 0.06 + rise * 0.06,
    y: -rise * 0.34,
    scale: 0.5 + rise * 0.5,
  };
}

/** Whether a presence keeps the avatar awake (eyes open and moving). */
export function avatarPresenceIsAwake(presence: AvatarPresence): boolean {
  return presence !== "asleep";
}
