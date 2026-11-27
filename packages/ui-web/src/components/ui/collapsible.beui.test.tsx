// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Disclosure } from "./disclosure";

it("uses BEUI reveal motion and a spring indicator while retaining Base UI disclosure state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <Disclosure summary="Advanced" defaultOpen>
          <p>Details</p>
        </Disclosure>,
      );
    });
    const trigger = container.querySelector("button")!;
    const panel = container.querySelector<HTMLElement>('[data-slot="collapsible-content"]')!;
    const fold = panel.querySelector<HTMLElement>('[data-beui="fold"]');
    const indicator = trigger.querySelector<HTMLElement>('[data-beui="indicator"]');
    expect(fold).not.toBeNull();
    expect(indicator).not.toBeNull();
    expect(panel.className).not.toContain("transition-");
    expect(panel.className).not.toContain("collapsible-panel-height");

    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("hidden")).toBe("until-found");
    expect(fold?.getAttribute("data-open")).toBe("false");
    await vi.waitFor(() => expect(indicator?.style.transform).toContain("rotate"));

    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(fold?.getAttribute("data-open")).toBe("true");
    expect(container.textContent).toContain("Details");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
