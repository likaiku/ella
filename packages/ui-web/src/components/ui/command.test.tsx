// @vitest-environment jsdom

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = () => {};
});

it("focuses the command input when its search icon is clicked", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <Command>
          <CommandInput aria-label="Search" />
        </Command>,
      );
    });
    const input = container.querySelector("input")!;
    input.focus();
    input.blur();
    await act(async () => {
      container.querySelector("svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(document.activeElement).toBe(input);
    expect(input.dataset.slot).toBe("input-group-control");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
});

it("moves the BEUI active layout with arrows and skips disabled rows", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const selected = vi.fn();
  try {
    await act(async () => {
      root.render(
        <Command>
          <CommandInput aria-label="Search" />
          <CommandList>
            <CommandGroup>
              <CommandItem value="one" onSelect={selected}>
                One
              </CommandItem>
              <CommandItem value="two" disabled>
                Two
              </CommandItem>
              <CommandItem value="three" onSelect={selected}>
                Three
              </CommandItem>
            </CommandGroup>
          </CommandList>
          <CommandEmpty>Nothing</CommandEmpty>
        </Command>,
      );
    });
    const input = container.querySelector("input")!;
    await act(async () => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    const active = container.querySelector('[data-slot="command-item"][data-active="true"]')!;
    expect(active.textContent).toContain("Three");
    expect(input.getAttribute("aria-activedescendant")).toBe(active.id);
    const indicator = active.querySelector("[data-beui-command-active]");
    expect(indicator).not.toBeNull();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(selected).toHaveBeenCalledWith("three");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
});

it("keeps query filtering and controlled value in the BEUI wrappers", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<HTMLInputElement>();
  try {
    await act(async () => {
      root.render(
        <Command value="alpha" onValueChange={vi.fn()}>
          <CommandInput ref={ref} aria-label="Filter" />
          <CommandList>
            <CommandGroup>
              <CommandItem value="alpha">Alpha</CommandItem>
              <CommandItem value="beta">Beta</CommandItem>
            </CommandGroup>
          </CommandList>
          <CommandEmpty>No matches</CommandEmpty>
        </Command>,
      );
    });
    await act(async () => {
      const input = ref.current!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "bet");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-slot="command-item"]')?.getAttribute("data-value"),
      ).toBe("beta");
    });
    expect(container.querySelector('[data-slot="command-empty"]')).toBeNull();
    expect(
      container.querySelector('[data-slot="command-item"]')?.getAttribute("data-selected"),
    ).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
});
