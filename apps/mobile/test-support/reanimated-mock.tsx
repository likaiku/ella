import type { ReactNode } from "react";
import { createElement, useMemo, useRef } from "react";

type Builder = {
  duration: (value: number) => Builder;
  delay: (value: number) => Builder;
  reduceMotion: (value: unknown) => Builder;
  withInitialValues: (value: unknown) => Builder;
  springify: () => Builder;
  damping: (value: number) => Builder;
  stiffness: (value: number) => Builder;
  build: () => Record<string, unknown>;
};

function builder(initial: Record<string, unknown> = {}): Builder {
  const options = { ...initial };
  const chain: Builder = {
    duration: (value) => {
      options.duration = value;
      return chain;
    },
    delay: (value) => {
      options.delay = value;
      return chain;
    },
    reduceMotion: (value) => {
      options.reduceMotion = value;
      return chain;
    },
    withInitialValues: (value) => {
      options.initialValues = value;
      return chain;
    },
    springify: () => chain,
    damping: (value) => {
      options.damping = value;
      return chain;
    },
    stiffness: (value) => {
      options.stiffness = value;
      return chain;
    },
    build: () => options,
  };
  return chain;
}

export const reanimatedTestState = {
  reduced: false,
  timings: [] as Array<{ to: unknown; duration?: number; reduceMotion?: unknown }>,
  springs: [] as unknown[],
  cancelled: 0,
};

function SurfaceDiv({ children }: { children?: ReactNode }) {
  return createElement("div", null, children);
}

function SurfaceSpan({ children }: { children?: ReactNode }) {
  return createElement("span", null, children);
}

export const Animated = {
  View: SurfaceDiv,
  Text: SurfaceSpan,
  ScrollView: SurfaceDiv,
  createAnimatedComponent: <T,>(component: T) => component,
};

export const Easing = {
  linear: (value: number) => value,
  ease: (value: number) => value,
  quad: (value: number) => value,
  cubic: (value: number) => value,
  in: (value: unknown) => value,
  out: (value: unknown) => value,
  inOut: (value: unknown) => value,
  bezier: () => (value: number) => value,
};

export const ReduceMotion = { System: "system", Never: "never", Always: "always" };

export const FadeIn = builder();
export const FadeOut = builder();
export const LinearTransition = builder();
export const ZoomIn = builder();
export const SlideInDown = builder();

export function useSharedValue<T>(value: T) {
  return useRef({ value }).current;
}

export function useDerivedValue<T>(sample: () => T) {
  const value = useMemo(
    () => ({
      get value() {
        return sample();
      },
    }),
    [sample],
  );
  return value as { value: T };
}

export function useAnimatedStyle<T>(sample: () => T) {
  return sample();
}

export function useAnimatedProps<T>(sample: () => T) {
  return sample();
}

export function useAnimatedReaction<T>(
  prepare: () => T,
  react: (current: T, previous: T | null) => void,
) {
  react(prepare(), null);
}

export function useReducedMotion() {
  return reanimatedTestState.reduced;
}

export function useAnimatedRef<T>() {
  return useRef<T>(null);
}

export function withTiming(
  to: unknown,
  options: { duration?: number; reduceMotion?: unknown } = {},
) {
  reanimatedTestState.timings.push({
    to,
    duration: options.duration,
    reduceMotion: options.reduceMotion,
  });
  return to;
}

export function withSpring(to: unknown) {
  reanimatedTestState.springs.push(to);
  return to;
}

export function withDelay(_delay: number, value: unknown) {
  return value;
}

export function withSequence(...values: unknown[]) {
  return values[0];
}

export function withRepeat(value: unknown) {
  return value;
}

export function cancelAnimation() {
  reanimatedTestState.cancelled += 1;
}

export function interpolate(value: number, input: number[], output: number[]) {
  const first = input[0] ?? 0;
  const firstOutput = output[0] ?? value;
  const last = input[input.length - 1] ?? first;
  const lastOutput = output[output.length - 1] ?? firstOutput;
  if (input.length < 2 || output.length < 2) return firstOutput;
  const span = last - first || 1;
  const progress = (value - first) / span;
  return firstOutput + (lastOutput - firstOutput) * progress;
}

export const Extrapolation = { CLAMP: "clamp", EXTEND: "extend", IDENTITY: "identity" };

export function interpolateColor(_value: number, _input: number[], output: string[]) {
  return output[0];
}

export function measure() {
  return null;
}

export default Animated;
