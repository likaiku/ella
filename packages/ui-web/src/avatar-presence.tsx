import type { AvatarPresence } from "@ella/core";
import { avatarPresenceDotCount } from "@ella/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EASE_IN_OUT, EASE_OUT } from "./beui/ease.js";
import { BeuiPulse } from "./beui/feedback.js";
import { beuiMotion, useInView, useReducedMotion } from "./beui/motion.js";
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
const subscribeVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

/** The shared, slowly ticking clock a sleeping avatar reads. */
export function useAvatarPresenceNow(enabled: boolean): number {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscription,
    () => sharedNow,
    () => Date.now(),
  );
}

/** Presence cues use Motion's viewport observer and stop with a hidden document. */
export function useAvatarCueMotion<ElementType extends Element = HTMLSpanElement>() {
  const ref = useRef<ElementType>(null);
  const inView = useInView(ref);
  const hidden = useSyncExternalStore(
    subscribeVisibility,
    () => document.hidden,
    () => false,
  );
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return { ref, running: mounted && inView && !hidden };
}

/** The cues a bot avatar shows beside its face, driven by canonical BEUI motion. */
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
  const { ref, running } = useAvatarCueMotion();
  const reduce = useReducedMotion();
  if (presence === "asleep") {
    return (
      <span
        ref={ref}
        aria-hidden="true"
        className={cn("ella-avatar-presence-z", className)}
        data-presence="asleep"
        data-paused={!running}
        style={{ fontSize: Math.max(9, Math.round(size * 0.34)) }}
      >
        {[0, 1].map((index) => (
          <beuiMotion.span
            key={index}
            style={{ left: index * 0.42, opacity: reduce ? 0.65 : 0 }}
            animate={
              running && !reduce
                ? { opacity: [0, 0.85, 0], x: [0, 0.5, 0.5], y: [0, 0, -1.35] }
                : { opacity: reduce ? 0.65 : 0 }
            }
            transition={
              running && !reduce
                ? { duration: 3.2, ease: EASE_OUT, repeat: Infinity, delay: index * 1.6 }
                : { duration: 0 }
            }
          >
            z
          </beuiMotion.span>
        ))}
      </span>
    );
  }
  const count = avatarPresenceDotCount(presence);
  if (count === 0) return null;
  const dot = Math.max(3, Math.round(size * 0.11));
  const working = presence === "working";
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn("ella-avatar-presence", className)}
      data-presence={presence}
      data-count={count}
      data-paused={!running}
      style={{
        right: -dot - 1,
        top: Math.round(size * 0.04),
        gap: Math.max(2, Math.round(dot * 0.55)),
        ["--ella-presence-dot" as string]: `${dot}px`,
        ["--ella-presence-ink" as string]: color,
      }}
    >
      {Array.from({ length: count }, (_, index) =>
        working ? (
          <BeuiPulse
            key={index}
            className="ella-avatar-presence-dot"
            style={{
              width: dot,
              height: dot,
              backgroundColor: color,
            }}
            animate={
              running
                ? reduce
                  ? { opacity: [1, 0.55, 1] }
                  : { opacity: [1, 0.3, 1] }
                : { opacity: 1 }
            }
            transition={{
              duration: reduce ? 1.4 : 1.15,
              ease: EASE_IN_OUT,
              repeat: running ? Infinity : 0,
              delay: running ? index * -0.18 : 0,
            }}
          />
        ) : (
          <span key={index} className="ella-avatar-presence-dot" />
        ),
      )}
    </span>
  );
}
