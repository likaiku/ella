import type { AvatarPresence } from "@ella/core";
import { avatarPresenceDotCount } from "@ella/core";
import { useSyncExternalStore } from "react";
import { cn } from "./lib/utils.js";

const listeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | null = null;
let sharedNow = Date.now();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!ticker) {
    sharedNow = Date.now();
    // One clock for every avatar: sleeping is a slow, shared notion of "a while".
    ticker = setInterval(() => {
      sharedNow = Date.now();
      for (const notify of listeners) notify();
    }, 30_000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}

const noSubscription = () => () => {};

/** The shared, slowly ticking clock a sleeping avatar reads. */
export function useAvatarPresenceNow(enabled: boolean): number {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscription,
    () => sharedNow,
    () => Date.now(),
  );
}

/**
 * The cues a bot avatar shows beside its face: pulsing felt dots while it works, one held
 * dot while it waits on the user, and drifting “z”s while it sleeps. Positions are
 * percentages of the avatar so the same overlay serves every size.
 */
export function AvatarPresenceOverlay({
  presence,
  color,
  size,
  className,
}: {
  presence: AvatarPresence;
  color: string;
  size: number;
  className?: string;
}) {
  if (presence === "asleep") {
    return (
      <span
        aria-hidden="true"
        className={cn("ella-avatar-presence-z", className)}
        data-presence="asleep"
        style={{ fontSize: Math.max(9, Math.round(size * 0.34)) }}
      >
        <span>z</span>
        <span>z</span>
      </span>
    );
  }
  const count = avatarPresenceDotCount(presence);
  if (count === 0) return null;
  const dot = Math.max(3, Math.round(size * 0.11));
  return (
    <span
      aria-hidden="true"
      className={cn("ella-avatar-presence", className)}
      data-presence={presence}
      data-count={count}
      style={{
        right: -dot - 1,
        top: Math.round(size * 0.04),
        gap: Math.max(2, Math.round(dot * 0.55)),
        ["--ella-presence-dot" as string]: `${dot}px`,
        ["--ella-presence-ink" as string]: color,
      }}
    >
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className="ella-avatar-presence-dot"
          style={{ animationDelay: `${index * -0.18}s` }}
        />
      ))}
    </span>
  );
}
