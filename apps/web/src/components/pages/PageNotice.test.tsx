// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageLoading } from "../PageLoading";
import { PageNotice, PageLoading as PageShapeLoading } from "./PageNotice";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the whole-page spinner only after a quick wait, through the BEUI reveal", async () => {
  vi.useFakeTimers();
  const view = createRoot(host.appendChild(document.createElement("div")));
  await act(async () => view.render(<PageLoading />));
  expect(host.querySelector('[data-slot="spinner"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(499));
  expect(host.querySelector('[data-slot="spinner"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(host.querySelector('[data-beui="fade-up"]')).not.toBeNull();
  expect(host.querySelector('[data-slot="spinner"]')).not.toBeNull();
  await act(async () => view.unmount());
});

it("exposes one loading status separately from the decorative skeleton", async () => {
  await act(async () => root.render(<PageShapeLoading />));

  const skeleton = host.querySelector('[data-testid="page-loading"]');
  expect(skeleton?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toBe("Loading page…");
  expect(status?.classList.contains("sr-only")).toBe(true);
  expect(status?.closest('[aria-hidden="true"]')).toBeNull();
  expect(skeleton?.querySelector('[data-beui="pulse"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("removes loading status when an error replaces it and keeps Retry usable", async () => {
  const retry = vi.fn();
  await act(async () => root.render(<PageShapeLoading />));
  await act(async () =>
    root.render(
      <PageNotice title="Could not open page" detail="Try again later." onRetry={retry} />,
    ),
  );

  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('[data-testid="page-loading"]')).toBeNull();
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Could not open page");
  const button = alert?.querySelector("button");
  expect(button?.textContent).toBe("Try again");
  await act(async () => button?.click());
  expect(retry).toHaveBeenCalledOnce();
});
