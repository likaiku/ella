// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  animateMotion,
  MotionView,
  stopMotion,
  useMotionClock,
  useMotionStyle,
  useMotionTransition,
  useMotionValue,
} from "./ella-motion";

const motion = vi.hoisted(() => ({
  reduced: false,
  timings: [] as Array<{ to: unknown; duration?: number; reduceMotion?: string }>,
  springs: 0,
}));

vi.mock("react-native-reanimated", () => {
  class Shared {
    constructor(public value: unknown) {}
  }
  const view = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    default: { View: view, createAnimatedComponent: () => view },
    Easing: {
      linear: (value: unknown) => value,
      out: (value: unknown) => value,
      cubic: (value: unknown) => value,
    },
    ReduceMotion: { System: "system", Never: "never" },
    FadeIn: {
      duration: () => ({
        reduceMotion: () => ({}),
        withInitialValues: () => ({ reduceMotion: () => ({}) }),
      }),
    },
    FadeOut: {
      duration: () => ({
        reduceMotion: () => ({}),
        withInitialValues: () => ({ reduceMotion: () => ({}) }),
      }),
    },
    useAnimatedStyle: (sample: () => unknown) => ({ sampledStyle: sample() }),
    useAnimatedProps: (sample: () => unknown) => sample(),
    useAnimatedReaction: () => undefined,
    useDerivedValue: <T,>(sample: () => T) => useRef(new Shared(sample())).current,
    useSharedValue: <T,>(value: T) => useRef(new Shared(value)).current,
    useReducedMotion: () => motion.reduced,
    withTiming: (
      to: unknown,
      options?: { duration?: number; reduceMotion?: string },
      complete?: (finished: boolean) => void,
    ) => {
      motion.timings.push({ to, duration: options?.duration, reduceMotion: options?.reduceMotion });
      complete?.(true);
      return to;
    },
    withSpring: (to: unknown) => {
      motion.springs += 1;
      return to;
    },
    withRepeat: (value: unknown) => value,
    cancelAnimation: () => undefined,
  };
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  motion.reduced = false;
  motion.timings.length = 0;
  motion.springs = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(node: ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

describe("canonical BEUI motion", () => {
  it("reports whether a motion completed before changing visible state", () => {
    const complete = vi.fn();
    let value: ReturnType<typeof useMotionValue<number>>;
    function Probe() {
      value = useMotionValue(0);
      animateMotion(value, -80, "timing", { duration: 180, onComplete: complete });
      return null;
    }
    render(<Probe />);
    expect(motion.timings.at(-1)).toMatchObject({ to: -80, duration: 180, reduceMotion: "system" });
    expect(complete).toHaveBeenCalledWith(true);
    expect(() => stopMotion(value)).not.toThrow();
  });
  it("keeps a split pane and divider centered on the same resizable value", () => {
    let paneStyle: unknown;
    let handleStyle: unknown;
    const sampled = (style: unknown) =>
      (style as { sampledStyle: Record<string, number> }).sampledStyle;
    function SplitMotion({ width }: { width: number }) {
      const pane = useMotionValue(width);
      pane.value = width;
      paneStyle = useMotionStyle(() => ({ width: pane.value }));
      handleStyle = useMotionStyle(() => ({ left: pane.value - 8 }));
      return null;
    }
    const view = render(<SplitMotion width={320} />);
    expect(sampled(paneStyle)).toEqual({ width: 320 });
    expect(sampled(handleStyle)).toEqual({ left: 312 });
    act(() => root?.render(<SplitMotion width={376} />));
    expect(sampled(paneStyle)).toEqual({ width: 376 });
    expect(sampled(handleStyle)).toEqual({ left: 368 });
    expect(view).toBeTruthy();
  });

  it("keeps a clock's elapsed phase when paused and resumed", () => {
    let elapsed = 0;
    function Clock({ running }: { running: boolean }) {
      const clock = useMotionClock(running, 24_000);
      elapsed = clock.value as number;
      return null;
    }
    const view = render(<Clock running />);
    expect(motion.timings.at(-1)).toMatchObject({ duration: 24_000, reduceMotion: "never" });
    act(() => vi.advanceTimersByTime(250));
    act(() => root?.render(<Clock running={false} />));
    const paused = elapsed;
    act(() => vi.advanceTimersByTime(500));
    expect(elapsed).toBe(paused);
    act(() => root?.render(<Clock running />));
    expect(elapsed).toBe(250);
    expect(motion.timings.at(-1)?.to).toBe(elapsed + 24_000);
    expect(view).toBeTruthy();
  });

  it("settles transitions directly when reduced motion is enabled", () => {
    motion.reduced = true;
    let current = 0;
    function Transition({ target }: { target: number }) {
      const value = useMotionTransition(target, "spring", 220);
      current = value.value as number;
      return null;
    }
    render(<Transition target={90} />);
    expect(current).toBe(90);
    expect(motion.springs).toBe(0);
    expect(motion.timings).toEqual([]);
  });

  it("uses the system reduced-motion setting for enter and exit motion", () => {
    motion.reduced = true;
    render(
      <MotionView reduce enter="fade" exit="rise">
        <span>content</span>
      </MotionView>,
    );
    expect(container?.textContent).toBe("content");
    expect(motion.timings).toEqual([]);
  });
});
