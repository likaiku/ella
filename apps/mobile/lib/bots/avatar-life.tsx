import { useTimeout } from "@ella/chat-ui/hooks";
import type {
  AvatarClock,
  AvatarLifeState,
  AvatarMotionMode,
  AvatarPoke,
  AvatarSegment,
} from "@ella/core";
import {
  AVATAR_POKE_SECONDS,
  AVATAR_POKES,
  AVATAR_REST_POSE,
  AVATAR_SETTLE_MS,
  avatarClipPool,
  avatarSchedule,
  avatarSchedulePose,
} from "@ella/core";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  animateMotion,
  useMotionClock,
  useMotionDerivedValue,
  useMotionValue,
} from "../../components/ui/beui/ella-motion";
import { useAppForeground } from "../platform/app-foreground";

const ScreenFocused = createContext(true);

/** Screens behind the visible one stop their avatars; avatars outside a screen count as shown. */
export function AvatarScreenFocus({
  navigation,
  children,
}: {
  navigation: {
    isFocused(): boolean;
    addListener(event: "focus" | "blur", listener: () => void): () => void;
  };
  children: ReactNode;
}) {
  const focused = useSyncExternalStore(
    (listener) => {
      const offFocus = navigation.addListener("focus", listener);
      const offBlur = navigation.addListener("blur", listener);
      return () => {
        offFocus();
        offBlur();
      };
    },
    () => navigation.isFocused(),
  );
  return <ScreenFocused value={focused}>{children}</ScreenFocused>;
}

/** Which list rows are on screen, fed by the list's viewability callback. */
export function createAvatarViewport() {
  let visible = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    update(keys: Iterable<string>) {
      visible = new Set(keys);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    has: (key: string) => visible.has(key),
  };
}
export type AvatarViewport = ReturnType<typeof createAvatarViewport>;

const Viewport = createContext<AvatarViewport | null>(null);
const RowKey = createContext<string | null>(null);

/** Lets the rows of one list know whether they are on screen. */
export function AvatarViewportScope({
  viewport,
  children,
}: {
  viewport: AvatarViewport;
  children: ReactNode;
}) {
  return <Viewport value={viewport}>{children}</Viewport>;
}

/** Marks the avatars inside as belonging to the list row `id`. */
export function AvatarRow({ id, children }: { id: string; children: ReactNode }) {
  return <RowKey value={id}>{children}</RowKey>;
}

const noViewport = () => () => undefined;

/**
 * Whether an avatar is on the visible screen of a foreground app and, inside a list,
 * in a row that is scrolled into view. Rows scrolled away freeze until they return.
 */
export function useAvatarOnScreen(): boolean {
  const foreground = useAppForeground();
  const focused = useContext(ScreenFocused);
  const viewport = useContext(Viewport);
  const row = useContext(RowKey);
  const rowVisible = useSyncExternalStore(viewport?.subscribe ?? noViewport, () =>
    viewport && row !== null ? viewport.has(row) : true,
  );
  return focused && foreground && rowVisible;
}

/** A clock long enough to never wrap while an avatar moves. */
const LIFE_RUN_SECONDS = 24 * 60 * 60;
/** How long motion takes to ease in and out of the still picture. */
export const AWAKE_MS = 600;
/** The spring that turns the face into the typing dots and back: quick, barely overshooting. */
export const MORPH_SPRING = { duration: 520, dampingRatio: 0.8 } as const;
/** The timeline is rebuilt this long before it runs out. */
const SCHEDULE_MARGIN_S = 5;

/**
 * The clip clock as the JS thread knows it: where it started and when (ms), or where it
 * stopped. The JS thread's read of a running animation can lag behind its frames.
 */
type ClockMirror = { base: number; since: number | null };
function clockNow({ base, since }: ClockMirror): number {
  return since === null ? base : base + (performance.now() - since) / 1000;
}

/**
 * Everything a moving avatar needs on the UI thread: a seconds clock, its 0–1 wake-up,
 * the clip timeline for its state, the typing-dots morph and the current tap poke.
 */
export function useLife(
  state: AvatarLifeState,
  clock: AvatarClock,
  size: number,
  mode: AvatarMotionMode,
) {
  const moving = clock !== "still";
  // The shared clock runs in milliseconds; avatar clips and schedules are authored in seconds.
  const milliseconds = useMotionClock(moving, LIFE_RUN_SECONDS * 1000);
  const seconds = useMotionDerivedValue(() => {
    "worklet";
    return milliseconds.value / 1000;
  });
  const awake = useMotionValue(0);
  // Only the chat's activity mark turns into the typing dots. A still or lazy avatar keeps
  // its face, and a parked one (Reduce Motion) only blinks.
  const dots = state === "thinking" && clock === "running" && mode === "running";
  const morph = useMotionValue(dots ? 1 : 0);
  const schedule = useMotionValue<AvatarSegment[]>([]);
  const poke = useMotionValue<AvatarPoke | null>(null);
  const pokeProgress = useMotionValue(1);
  const mirror = useRef<ClockMirror>({ base: 0, since: null });
  const pool = avatarClipPool(state, size, mode);
  useEffect(() => {
    awake.value = animateMotion(awake, clock === "running" ? 1 : 0, "timing", {
      duration: AWAKE_MS,
      easing: (value) => {
        "worklet";
        return value * value * (3 - 2 * value);
      },
    }) as never;
  }, [clock, awake]);
  useEffect(() => {
    morph.value = animateMotion(morph, dots ? 1 : 0, "spring", {
      spring: MORPH_SPRING,
    }) as never;
  }, [dots, morph]);
  useEffect(() => {
    if (!moving) {
      mirror.current = { base: clockNow(mirror.current), since: null };
      return;
    }
    // The JS thread sets where the clock starts, so it can tell the time without reading it.
    const start = clockNow(mirror.current);
    mirror.current = { base: start, since: performance.now() };
    return () => {
      mirror.current = { base: clockNow(mirror.current), since: null };
    };
  }, [moving]);
  useEffect(() => {
    if (!moving) return;
    let timer: ReturnType<typeof setTimeout>;
    const plan = () => {
      // Pick up from wherever the head is now, as the next clip's bridge.
      const now = clockNow(mirror.current);
      const pose = schedule.value.length ? avatarSchedulePose(schedule.value, now) : undefined;
      const next = avatarSchedule(pool, now, pose ?? AVATAR_REST_POSE, Math.random);
      schedule.value = next;
      const last = next[next.length - 1];
      const remaining = last ? last.start + last.duration - now : 0;
      timer = setTimeout(plan, Math.max(remaining - SCHEDULE_MARGIN_S, 1) * 1000);
    };
    plan();
    return () => clearTimeout(timer);
  }, [moving, pool, schedule]);
  return { seconds, awake, morph, schedule, poke, pokeProgress };
}

export type AvatarLife = ReturnType<typeof useLife>;

/** Plays the next tap reaction on a moving avatar. */
export function usePoke(
  { poke, pokeProgress }: Pick<AvatarLife, "poke" | "pokeProgress">,
  enabled: boolean,
) {
  const next = useRef(0);
  useEffect(() => {
    if (enabled) return;
    poke.value = null;
    pokeProgress.value = 1;
  }, [enabled, poke, pokeProgress]);
  return () => {
    if (!enabled) return;
    const kind = AVATAR_POKES[next.current % AVATAR_POKES.length]!;
    next.current += 1;
    // The reaction runs on its own 0–1 clock on the UI thread. Reading the clip clock here
    // could lag behind the frames, and the reaction would look already over.
    poke.value = kind;
    pokeProgress.value = 0;
    pokeProgress.value = animateMotion(pokeProgress, 1, "timing", {
      duration: AVATAR_POKE_SECONDS[kind] * 1000,
      easing: (value) => {
        "worklet";
        return value;
      },
    }) as never;
  };
}

/** True for a moment after a bot goes back to rest, so its pose can spring home. */
export function useSettling(state: AvatarLifeState): boolean {
  const [settling, setSettling] = useState(false);
  // Counts returns to idle, so each one restarts the settle timer even if `settling` never dropped.
  const [settles, setSettles] = useState(0);
  const previous = useRef(state);
  useEffect(() => {
    const wasActive = previous.current !== "idle";
    previous.current = state;
    const settlesNow = state === "idle" && wasActive;
    setSettling(settlesNow);
    if (settlesNow) setSettles((count) => count + 1);
  }, [state]);
  useTimeout(() => setSettling(false), settling ? AVATAR_SETTLE_MS : null, settles);
  // The render that sees the bot stop already counts, so motion never blinks off and on.
  return settling || (state === "idle" && previous.current !== "idle");
}
