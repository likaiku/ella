// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToolActivityDisclosure, ToolSteps } from "./ToolActivityDisclosure";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
}));

it("uses a transform-free BEUI pulse for only the current tool step", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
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
      root.render(<ToolSteps steps={[{ label: "Reading notes", count: 2 }]} currentIndex={0} />);
    });
    const running = container.querySelector<HTMLElement>("[data-tool-state]")!;
    expect(running.dataset.toolState).toBe("running");
    expect(running.textContent).toBe("◷");
    await vi.waitFor(() => expect(Number(running.style.opacity)).toBeGreaterThan(0.5));
    expect(Number(running.style.opacity)).toBeLessThanOrEqual(1);
    expect(running.style.transform).not.toContain("translate");
    expect(container.textContent).toContain("Reading notes ×2");
    expect(container.innerHTML).not.toContain("rkPulse");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("uses the shared disclosure indicator and resets it when the run changes phase", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
  const disclosure = (live: boolean) => (
    <ToolActivityDisclosure live={live} stepCount={1}>
      <span>Tool details</span>
    </ToolActivityDisclosure>
  );
  try {
    await act(async () => root.render(disclosure(true)));
    const trigger = container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const indicator = trigger.querySelector<HTMLElement>('[data-beui="indicator"]');
    expect(indicator).not.toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.querySelector("svg")?.getAttribute("class")).not.toContain(
      "transition-transform",
    );
    await vi.waitFor(() => expect(indicator?.style.transform).toContain("rotate"));

    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await act(async () => root.render(disclosure(false)));
    expect(container.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    await act(async () => root.render(disclosure(true)));
    expect(container.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
