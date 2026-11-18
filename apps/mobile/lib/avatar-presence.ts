import { useSyncExternalStore } from "react";

let now = Date.now();
const listeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!ticker) {
    now = Date.now();
    ticker = setInterval(() => {
      now = Date.now();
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

/** One slow clock for every avatar, so sleeping is shared rather than per-avatar timers. */
export function useAvatarPresenceNow(enabled: boolean): number {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscription,
    () => now,
    () => Date.now(),
  );
}
