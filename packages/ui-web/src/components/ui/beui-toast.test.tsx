// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Toaster, toast } from "./sonner";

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
  await act(async () => toast.dismiss());
  await vi.waitFor(() => expect(document.querySelector('[data-beui="toast-item"]')).toBeNull());
  await act(async () => root.unmount());
  expect(document.querySelector('[data-beui="toast-stack"]')).toBeNull();
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("renders notifications in the BEUI animated stack rather than Sonner", async () => {
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <Toaster portalRoot={container} />
      </MotionConfig>,
    ),
  );
  await act(async () => {
    toast("Saved", { id: "saved" });
  });
  const stack = document.querySelector<HTMLElement>('[data-beui="toast-stack"]');
  expect(stack).not.toBeNull();
  expect(stack?.getAttribute("aria-live")).toBe("polite");
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(document.querySelector('[data-beui="toast-item"]')?.textContent).toContain("Saved");
});

it("keeps actions, custom content and dismissal callbacks", async () => {
  const action = vi.fn();
  const dismissed = vi.fn();
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <Toaster portalRoot={container} />
      </MotionConfig>,
    ),
  );
  await act(async () => {
    toast.custom(() => <span>Custom notice</span>, {
      id: "custom",
      duration: Number.POSITIVE_INFINITY,
      dismissible: false,
      onDismiss: dismissed,
    });
    toast("Update available", {
      id: "update",
      duration: Number.POSITIVE_INFINITY,
      action: { label: "Reload", onClick: action },
      onDismiss: dismissed,
    });
  });
  const custom = document.querySelector<HTMLElement>('[data-beui="toast-item"]')!;
  expect(
    custom.textContent,
    `${custom.outerHTML}\nconnected=${custom.isConnected} parent=${custom.parentElement?.outerHTML}`,
  ).toContain("Custom notice");
  expect(custom.querySelector('[aria-label="Dismiss toast"]')).toBeNull();
  const actionButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Reload",
  )!;
  expect(actionButton.getAttribute("data-beui")).toBe("button");
  await act(async () => actionButton.click());
  expect(action).toHaveBeenCalledTimes(1);
  await act(async () => toast.dismiss("update"));
  expect(dismissed).toHaveBeenCalledTimes(1);
});

it("expires finite notifications and preserves status feedback", async () => {
  vi.useFakeTimers();
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <Toaster portalRoot={container} />
      </MotionConfig>,
    ),
  );
  await act(async () => {
    toast.error("Could not save", { id: "failed", duration: 100 });
  });
  const item = document.querySelector<HTMLElement>('[data-beui="toast-item"]')!;
  expect(item.getAttribute("data-status")).toBe("error");
  expect(item.textContent).toContain("Could not save");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(document.querySelector('[data-beui="toast-item"]')).toBeNull();
});

it("expires notifications hidden by the visible stack limit", async () => {
  vi.useFakeTimers();
  const dismissed = vi.fn();
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <Toaster portalRoot={container} />
      </MotionConfig>,
    ),
  );
  await act(async () => {
    toast("Hidden notice", { id: "hidden", duration: 100, onDismiss: dismissed });
    for (let index = 0; index < 4; index++) {
      toast(`Visible notice ${index}`, {
        id: `visible-${index}`,
        duration: Number.POSITIVE_INFINITY,
      });
    }
  });
  expect(document.querySelectorAll('[data-beui="toast-item"]')).toHaveLength(4);
  expect(document.body.textContent).not.toContain("Hidden notice");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(dismissed).toHaveBeenCalledExactlyOnceWith("hidden");
});

it("updates an existing notification without creating a duplicate", async () => {
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <Toaster portalRoot={container} />
      </MotionConfig>,
    ),
  );
  await act(async () => {
    toast("Working", { id: "work", duration: Number.POSITIVE_INFINITY });
    toast("Finished", { id: "work", duration: Number.POSITIVE_INFINITY });
  });
  const items = document.querySelectorAll('[data-beui="toast-item"]');
  expect(items).toHaveLength(1);
  expect(items[0]?.textContent).toContain("Finished");
  expect(items[0]?.textContent).not.toContain("Working");
});
