// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LoadingState, Shimmer, SuccessPop } from "./primitives";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("uses BEUI's self-contained shimmer style and text", () => {
  act(() => root.render(<Shimmer>Thinking</Shimmer>));
  expect(container.querySelector(".beui-text-shimmer")?.textContent).toBe("Thinking");
  expect(container.querySelector(".beui-text-shimmer")).not.toBeNull();
  expect(container.querySelector("style")?.textContent).toContain("beui-text-shimmer");
});

it("announces the default BEUI dot-matrix loader and preserves a supplied indicator", async () => {
  await act(async () => {
    root.render(<LoadingState label="Reading files" startedAt={1_000} />);
  });
  const status = container.querySelector<HTMLElement>('[role="status"]')!;
  expect(status).not.toBeNull();
  expect(status.getAttribute("aria-label")).toBe("Reading files");
  expect(status.querySelectorAll("[data-loader-cell]")).toHaveLength(9);
  expect(container.textContent).toContain("Reading files");

  await act(async () => {
    root.render(<LoadingState label="Using custom indicator" indicator={<i data-custom />} />);
  });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Using custom indicator");
  expect(container.querySelector("[data-custom]")).not.toBeNull();
});

it("settles the BEUI success mark without movement under reduced motion", async () => {
  await act(async () => {
    root.render(<SuccessPop label="Saved" />);
  });
  const status = container.querySelector<HTMLElement>('[role="status"]')!;
  const mark = status.querySelector<HTMLElement>("[data-success-mark]")!;
  expect(status.textContent).toContain("Saved");
  await vi.waitFor(() => expect(mark.style.opacity).toBe("1"));
  expect(mark.style.transform).not.toContain("scale");
  expect(mark.style.transform).not.toContain("translate");
});
