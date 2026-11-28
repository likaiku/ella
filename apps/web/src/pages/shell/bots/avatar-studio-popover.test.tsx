// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { stubIntersectionObserver } from "../test-intersection-observer";
import { AvatarStudioPopover } from "./avatar-studio-popover";

let container: HTMLDivElement;
let root: Root;
const changed = vi.fn<(value: string) => void>();

function Harness({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return (
    <AvatarStudioPopover
      value={value}
      identity="sample-bot"
      onChange={(next) => {
        changed(next);
        setValue(next);
      }}
    />
  );
}

beforeEach(() => {
  stubIntersectionObserver();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  changed.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === name || node.textContent === name,
  );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
async function click(name: string) {
  await act(async () => button(name).click());
}
async function render(value: string) {
  await act(async () => root.render(<Harness initial={value} />));
}

describe("Avatar Studio", () => {
  it("offers only eight shapes and replaces legacy photos in the preview", async () => {
    await render("data:image/png;base64,AAAA");
    await click("Customize bot avatar");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(0);
    for (const shape of [
      "hex",
      "wedge",
      "squircle",
      "tablet",
      "pebble",
      "blob",
      "teardrop",
      "cloud",
    ]) {
      expect(button(shape)).toBeDefined();
    }
    expect(changed).not.toHaveBeenCalled();
  });

  it("preserves the selected shape when changing color", async () => {
    await render("#8B5CF6::shape_2");
    await click("Customize bot avatar");
    await click("Color #00C972");
    expect(changed).toHaveBeenLastCalledWith("#00C972::shape_2");
    await click("cloud");
    expect(changed).toHaveBeenLastCalledWith("#00C972::shape_7");
  });
});
