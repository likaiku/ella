// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Progress } from "./progress";
import { Skeleton } from "./skeleton";
import { Toaster, toast } from "./sonner";
import { Stepper } from "./stepper";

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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps progress semantics while the BEUI indicator follows value changes", async () => {
  await act(async () => {
    root.render(<Progress value={25} aria-label="Upload" />);
  });
  const progress = container.querySelector<HTMLElement>('[role="progressbar"]')!;
  const indicator = container.querySelector<HTMLElement>('[data-slot="progress-indicator"]')!;
  expect(progress.getAttribute("aria-valuenow")).toBe("25");
  expect(indicator.getAttribute("data-beui")).toBe("progress");
  expect(indicator.className).not.toContain("transition-all");
  await act(async () => {
    root.render(<Progress value={75} aria-label="Upload" />);
  });
  expect(progress.getAttribute("aria-valuenow")).toBe("75");
  await vi.waitFor(() => expect(indicator.style.transform).toContain("0.75"));
});

it("keeps indeterminate progress readable without inventing a numeric value", async () => {
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="always">
        <Progress value={null} aria-label="Preparing" />
      </MotionConfig>,
    );
  });
  const progress = container.querySelector<HTMLElement>('[role="progressbar"]')!;
  const indicator = container.querySelector<HTMLElement>('[data-slot="progress-indicator"]')!;
  expect(progress.hasAttribute("aria-valuenow")).toBe(false);
  expect(indicator.getAttribute("data-indeterminate")).toBe("");
  expect(indicator.style.transform).not.toContain("translateX");
});

it("uses the BEUI pulse for skeletons without a transform", async () => {
  await act(async () => {
    root.render(<Skeleton aria-label="Loading conversation" />);
  });
  const skeleton = container.querySelector<HTMLElement>('[data-slot="skeleton"]')!;
  expect(skeleton.getAttribute("data-beui")).toBe("pulse");
  expect(skeleton.getAttribute("aria-label")).toBe("Loading conversation");
  expect(skeleton.className).not.toContain("animate-pulse");
  expect(skeleton.style.transform).toBe("");
});

it("uses the BEUI spinner for a loading toast", async () => {
  await act(async () => root.render(<Toaster />));
  await act(async () => {
    toast.loading("Working", { id: "loading-toast", duration: Number.POSITIVE_INFINITY });
  });
  const item = document.querySelector('[data-beui="toast-item"][data-status="loading"]');
  expect(item?.querySelector('[data-slot="spinner"]')).not.toBeNull();
  await act(async () => toast.dismiss("loading-toast"));
});

it("selects a completed step through the BEUI button without changing its accessible name", async () => {
  const selected = vi.fn();
  await act(async () => {
    root.render(
      <Stepper
        completeLabel="Complete"
        onSelect={selected}
        steps={[
          { id: "model setup", title: "Model", status: "complete", selectable: true },
          { id: "apps", title: "Apps", status: "current" },
        ]}
      />,
    );
  });
  const button = container.querySelector<HTMLButtonElement>('[data-slot="stepper-select"]')!;
  expect(button.getAttribute("data-beui")).toBe("button");
  const ids = button.getAttribute("aria-labelledby")!.split(" ");
  expect(ids).toHaveLength(2);
  expect(container.querySelector(`#${ids[0]}`)?.textContent).toBe("Model");
  expect(container.querySelector(`#${ids[1]}`)?.textContent).toBe("Complete");
  await act(async () => button.click());
  expect(selected).toHaveBeenCalledWith("model setup");
});
