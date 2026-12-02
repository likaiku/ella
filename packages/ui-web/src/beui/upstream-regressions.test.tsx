// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BeuiCollapsiblePanel, BeuiFade, BeuiSurface } from "./feedback.js";
import { BeuiLoaderDotMatrix } from "./loader.js";
import { TextShimmer } from "./text-shimmer.js";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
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
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(node: ReactNode) {
  await act(async () => {
    root.render(<MotionConfig reducedMotion="never">{node}</MotionConfig>);
    await flush();
  });
}

it("fades and translates a portal surface in from its inactive state", async () => {
  await render(<BeuiSurface side="bottom">Panel</BeuiSurface>);
  const surface = container.querySelector<HTMLElement>('[data-beui="surface"]')!;
  expect(Number(surface.style.opacity)).toBeLessThan(1);
  expect(surface.style.transform).toContain("6px");
});

it("travels the full sheet height plus its clearance on entrance", async () => {
  await render(
    <BeuiSurface side="bottom" drawer>
      Panel
    </BeuiSurface>,
  );
  const surface = container.querySelector<HTMLElement>('[data-beui="surface"]')!;
  expect(surface.style.transform).toContain("calc(100% + 16px)");
});

it("fades a newly mounted backdrop in instead of suppressing its entrance", async () => {
  await render(<BeuiFade>Backdrop</BeuiFade>);
  const backdrop = container.querySelector<HTMLElement>('[data-beui="fade"]')!;
  expect(Number(backdrop.style.opacity)).toBeLessThan(1);
});

it("uses the upstream text shimmer duration by default", async () => {
  await render(<TextShimmer>Working</TextShimmer>);
  const text = container.querySelector<HTMLElement>(".beui-text-shimmer")!;
  expect(text.style.animation).toBe("beui-text-shimmer 2.5s linear infinite");
});

it("sets collapsible height directly so layout projection owns the fold", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
  await render(<BeuiCollapsiblePanel open>Details</BeuiCollapsiblePanel>);
  const panel = container.querySelector<HTMLElement>('[data-beui="collapsible-panel"]')!;
  expect(panel.style.height).toBe("40px");
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <BeuiCollapsiblePanel open={false}>Details</BeuiCollapsiblePanel>
      </MotionConfig>,
    );
  });
  expect(panel.style.height).toBe("1px");
});

it("lays out the dot matrix with the computed gap and explicit columns", async () => {
  await render(<BeuiLoaderDotMatrix size={20} />);
  const matrix = container.querySelector<HTMLElement>('[data-loader="dot-matrix"]')!;
  expect(Number.parseFloat(matrix.style.gap)).toBeCloseTo(2.8);
  expect(matrix.style.gridTemplateColumns).toBe("repeat(3, 4.8px)");
  const first = matrix.querySelector<HTMLElement>("[data-loader-cell]")!;
  expect(first.style.width).toBe("4.8px");
  expect(first.style.height).toBe("4.8px");
});
