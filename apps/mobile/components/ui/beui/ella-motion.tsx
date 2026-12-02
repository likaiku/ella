import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import type { ViewProps } from "react-native";
import type { AnimatableValue, SharedValue } from "react-native-reanimated";
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useReducedMotionPreference } from "./hooks/use-reduced-motion";

/** The one place product code obtains Reanimated's reduced-motion value. */
export const useBEUIReducedMotion = useReducedMotion;

export const BEUIAnimated = Animated;

/** Product-owned motion values, created by the vendored BEUI adapter. */
export const useMotionValue = useSharedValue;
export const useMotionDerivedValue = useDerivedValue;
export type MotionValue<T> = SharedValue<T>;

/** A frame clock for UI-thread drawing that can sample fewer frames than the display renders. */
export function useMotionFrameClock(minFrameMs: number) {
  const elapsed = useMotionValue(0);
  useFrameCallback(({ timeSinceFirstFrame }) => {
    "worklet";
    if (timeSinceFirstFrame - elapsed.value >= minFrameMs) elapsed.value = timeSinceFirstFrame;
  });
  return elapsed;
}

/** Stop and hold a motion value at its current frame. */
export function stopMotion<T>(value: MotionValue<T>) {
  cancelAnimation(value);
}

/** Run a deterministic timing or spring without exposing Reanimated imports to screens. */
export function animateMotion<T extends AnimatableValue>(
  _value: MotionValue<T>,
  to: T,
  kind: "timing" | "spring" = "timing",
  options: {
    duration?: number;
    easing?: (value: number) => number;
    spring?: { duration?: number; dampingRatio?: number };
    onComplete?: (finished: boolean) => void;
  } = {},
) {
  "worklet";
  return kind === "spring"
    ? withSpring(to, {
        ...options.spring,
        reduceMotion: ReduceMotion.System,
      })
    : withTiming(
        to,
        {
          duration: options.duration ?? 220,
          easing: options.easing ?? Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        },
        (finished) => options.onComplete?.(finished === true),
      );
}

/** A continuously advancing UI-thread clock which preserves its phase across pauses. */
export function useMotionClock(running: boolean, loopMs = 24_000) {
  const value = useMotionValue(0);
  const mirror = useRef({ elapsed: 0, since: null as number | null });
  useEffect(() => {
    if (!running) return;
    const base = mirror.current.elapsed;
    mirror.current = { elapsed: base, since: performance.now() };
    value.value = base as never;
    value.value = withRepeat(
      withTiming(base + loopMs, {
        duration: loopMs,
        easing: Easing.linear,
        reduceMotion: ReduceMotion.Never,
      }),
      -1,
      false,
      undefined,
      ReduceMotion.Never,
    ) as never;
    return () => {
      const started = mirror.current;
      mirror.current = {
        elapsed:
          started.elapsed + Math.max(0, performance.now() - (started.since ?? performance.now())),
        since: null,
      };
      cancelAnimation(value);
      value.value = mirror.current.elapsed as never;
    };
  }, [loopMs, running, value]);
  return value;
}

/** Settle immediately under Reduce Motion; otherwise use the shared BEUI spring/timing. */
export function useMotionTransition(
  target: number,
  kind: "timing" | "spring" = "timing",
  duration = 220,
) {
  const reduced = useBEUIReducedMotion();
  const value = useMotionValue(target);
  useEffect(() => {
    value.value = reduced ? target : animateMotion(value, target, kind, { duration });
  }, [duration, kind, reduced, target, value]);
  return value;
}

/** Observe UI-thread state without moving keyboard or gesture ownership into the adapter. */
export function useMotionReaction<T>(
  prepare: () => T,
  react: (current: T, previous: T | null) => void,
) {
  useAnimatedReaction(prepare, react);
}

/** BEUI hook aliases need explicit worklet directives on callbacks passed from product code. */
export const useMotionStyle = useAnimatedStyle;
type MotionStyleHandle = ReturnType<typeof useAnimatedStyle>;

/** A native SVG property sampler; SVG hosts keep their existing renderer and matrix contract. */
export function useMotionSvgProps<T extends Record<string, unknown>>(sample: () => T) {
  return useAnimatedProps(sample);
}

const fadeIn = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const fadeOut = FadeOut.duration(160).reduceMotion(ReduceMotion.System);
function riseIn() {
  "worklet";
  const timing = {
    duration: 180,
    easing: Easing.out(Easing.cubic),
    reduceMotion: ReduceMotion.System,
  };
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 6 }] },
    animations: {
      opacity: withTiming(1, timing),
      transform: [{ translateY: withTiming(0, timing) }],
    },
  };
}

function riseOut() {
  "worklet";
  const timing = {
    duration: 160,
    easing: Easing.out(Easing.cubic),
    reduceMotion: ReduceMotion.System,
  };
  return {
    initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
    animations: {
      opacity: withTiming(0, timing),
      transform: [{ translateY: withTiming(-3, timing) }],
    },
  };
}

const emptyMotionStyle = () => {
  "worklet";
  return {};
};

/**
 * BEUI-owned view motion. Product code supplies only the state sampler and desired transition;
 * reduced motion removes enter/exit animations while leaving the rendered state intact.
 */
export function MotionView({
  sample,
  reduce = false,
  enter,
  exit = "fade",
  children,
  style,
  ...props
}: Omit<ViewProps, "style"> & {
  sample?: (() => Record<string, unknown>) | MotionStyleHandle | NonNullable<ViewProps["style"]>;
  reduce?: boolean;
  enter?: "fade" | "rise";
  exit?: "fade" | "rise";
  children?: ReactNode;
  style?: ViewProps["style"];
}) {
  const sampled = typeof sample === "function" ? sample : undefined;
  const animatedStyle = useAnimatedStyle(sampled ?? emptyMotionStyle);
  return (
    <Animated.View
      style={[animatedStyle, typeof sample === "function" ? undefined : sample, style]}
      entering={reduce || !enter ? undefined : enter === "rise" ? riseIn : fadeIn}
      exiting={reduce || !exit ? undefined : exit === "rise" ? riseOut : fadeOut}
      {...props}
    >
      {children}
    </Animated.View>
  );
}

export { useReducedMotionPreference };
