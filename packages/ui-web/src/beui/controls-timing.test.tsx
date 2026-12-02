// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BeuiTabIndicator } from "./controls.js";

const clock = vi.hoisted(() => {
  let now = 0;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  return {
    advance(milliseconds: number) {
      const end = now + milliseconds;
      while (now < end) {
        now = Math.min(now + 16, end);
        const batch = [...callbacks.values()];
        callbacks.clear();
        for (const callback of batch) callback(now);
      }
    },
  };
});

it("glides the tab indicator with upstream's more damped spring", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <MotionConfig reducedMotion="never">
          <BeuiTabIndicator layoutId="section" animate={{ x: 100 }} />
        </MotionConfig>,
      );
    });
    await act(async () => clock.advance(16));
    await act(async () => clock.advance(16));
    for (let frame = 0; frame < 7; frame++) {
      await act(async () => clock.advance(16));
    }
    const indicator = container.querySelector<HTMLElement>("[data-beui-tabs-indicator]")!;
    const translate = indicator.style.transform.match(/translateX\(([-\d.]+)px\)/);
    expect(translate).not.toBeNull();
    expect(Number(translate?.[1])).toBeGreaterThan(55);
    expect(Number(translate?.[1])).toBeLessThan(65);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
