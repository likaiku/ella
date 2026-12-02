// @vitest-environment jsdom

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { RadioGroup, RadioGroupItem } from "./radio-group";
import { Switch } from "./switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import { Textarea } from "./textarea";

class TestPointerEvent extends MouseEvent {
  pointerType = "mouse";
  isPrimary = true;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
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

it("leaves button press motion to BEUI instead of CSS transitions", async () => {
  await act(async () => root.render(<Button>Continue</Button>));
  const button = container.querySelector<HTMLButtonElement>('[data-slot="button"]')!;
  expect(button.getAttribute("data-beui")).toBe("button");
  expect(button.className).not.toContain("transition-all");
  expect(button.className).not.toContain("active:not-aria-[haspopup]:translate-y-px");
});

it("keeps compact controls small for pointers and 44px on coarse pointers", async () => {
  await act(async () => root.render(<Button size="compact-touch">Compact</Button>));
  const button = container.querySelector<HTMLButtonElement>('[data-slot="button"]')!;
  expect(button.className).toContain("h-7");
  expect(button.className).toContain("pointer-coarse:h-11");
});

it("lets an inline text button grow with its surrounding prose", async () => {
  await act(async () => {
    root.render(
      <Button variant="text" size="inline">
        Inline
      </Button>,
    );
  });
  const button = container.querySelector<HTMLButtonElement>('[data-slot="button"]')!;
  expect(button.className).toContain("h-auto");
  expect(button.className).toContain("text-inherit");
  expect(button.className).toContain("leading-inherit");
  expect(button.className).not.toContain("whitespace-nowrap");
});

it("keeps text controls editable without competing CSS transitions", async () => {
  await act(async () => {
    root.render(
      <>
        <Input aria-label="Name" />
        <Textarea aria-label="Notes" />
      </>,
    );
  });
  const input = container.querySelector<HTMLInputElement>("input")!;
  const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(input.className).not.toContain("transition-");
  expect(textarea.className).not.toContain("transition-");
  await act(async () => {
    input.value = "Ada";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("Ada");
});

it("keeps checkbox semantics and ref while drawing the BEUI check", async () => {
  const ref = createRef<HTMLButtonElement>();
  const changed = vi.fn();
  await act(async () =>
    root.render(<Checkbox ref={ref} onCheckedChange={changed} aria-label="Notify" />),
  );
  const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  await act(async () => checkbox.click());
  expect(checkbox.getAttribute("aria-checked")).toBe("true");
  expect(changed.mock.calls[0]?.[0]).toBe(true);
  expect(ref.current).toBe(checkbox);
  expect(checkbox.querySelector("[data-beui-checkmark]")).not.toBeNull();
});

it("springs the switch thumb without replacing controlled switch behavior", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(<Switch checked={false} onCheckedChange={changed} aria-label="Notify" />),
  );
  const control = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const thumb = control.querySelector<HTMLElement>("[data-beui-switch-thumb]")!;
  await act(async () => control.click());
  expect(changed.mock.calls[0]?.[0]).toBe(true);
  expect(control.getAttribute("aria-checked")).toBe("false");
  expect(thumb).not.toBeNull();
});

it("stretches a pressed switch thumb toward its destination", async () => {
  await act(async () =>
    root.render(<Switch checked onCheckedChange={vi.fn()} aria-label="Notify" />),
  );
  const control = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const thumb = control.querySelector<HTMLElement>("[data-beui-switch-thumb]")!;
  await act(async () => {
    thumb.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true }));
  });
  const stretch = thumb.firstElementChild as HTMLElement | null;
  expect(stretch?.className).toContain("ml-1");
  await vi.waitFor(() => expect(thumb.style.transform).toContain("scale(0.9)"));
  await act(async () => {
    thumb.dispatchEvent(new TestPointerEvent("pointerup", { bubbles: true }));
  });
  expect(thumb.firstElementChild?.className).not.toContain("ml-1");
});

it("shakes a disabled switch thumb after a press", async () => {
  await act(async () =>
    root.render(<Switch disabled onCheckedChange={vi.fn()} aria-label="Notify" />),
  );
  const control = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(control.disabled).toBe(true);
  const thumb = control.querySelector<HTMLElement>("[data-beui-switch-thumb]")!;
  const offsets: number[] = [];
  const observer = new MutationObserver(() => {
    const value = thumb.style.transform.match(/translateX\(([-\d.]+)px\)/);
    if (value) offsets.push(Math.abs(Number(value[1])));
  });
  observer.observe(thumb, { attributes: true, attributeFilter: ["style"] });
  try {
    await act(async () => {
      thumb.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true }));
    });
    await vi.waitFor(
      () => expect(offsets.some((offset) => offset > 0.5 && offset < 3)).toBe(true),
      {
        timeout: 1500,
      },
    );
  } finally {
    observer.disconnect();
  }
});

it("retains radio keyboard selection and uses a shared-layout BEUI indicator", async () => {
  await act(async () => {
    root.render(
      <RadioGroup defaultValue="one" aria-label="Choice">
        <RadioGroupItem value="one" aria-label="One" />
        <RadioGroupItem value="two" aria-label="Two" />
      </RadioGroup>,
    );
  });
  const one = container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="One"]')!;
  const two = container.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Two"]')!;
  await act(async () => {
    one.focus();
    one.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(two.getAttribute("aria-checked")).toBe("true");
  expect(two.querySelector("[data-beui-radio-indicator]")).not.toBeNull();
});

it("uses the default tab indicator when the optional variant is null", async () => {
  await act(async () => {
    root.render(
      <Tabs defaultValue="one">
        <TabsList aria-label="Sections" variant={null}>
          <TabsTrigger value="one">One</TabsTrigger>
        </TabsList>
        <TabsContent value="one">First panel</TabsContent>
      </Tabs>,
    );
  });
  const list = container.querySelector('[role="tablist"]')!;
  const tab = container.querySelector('[role="tab"]')!;
  expect(list.getAttribute("data-variant")).toBe("default");
  expect(tab.querySelector("[data-beui-tabs-indicator]")).not.toBeNull();
});

it("keeps tab composition and selection with a BEUI shared-layout pill", async () => {
  await act(async () => {
    root.render(
      <Tabs defaultValue="one">
        <TabsList aria-label="Sections">
          <TabsTrigger value="one">One</TabsTrigger>
          <TabsTrigger value="two">Two</TabsTrigger>
        </TabsList>
        <TabsContent value="one">First panel</TabsContent>
        <TabsContent value="two">Second panel</TabsContent>
      </Tabs>,
    );
  });
  const two = container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
  await act(async () => two.click());
  expect(two.getAttribute("aria-selected")).toBe("true");
  expect(two.querySelector("[data-beui-tabs-indicator]")).not.toBeNull();
  expect(two.className).not.toContain("transition-");
  expect(container.textContent).toContain("Second panel");
});
