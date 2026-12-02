// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Badge } from "./badge";
import { Checkbox } from "./checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "./input-otp";
import { ScrollArea, ScrollBar } from "./scroll-area";
import { Switch } from "./switch";
import { Table, TableBody, TableCell, TableRow } from "./table";
import { Toggle } from "./toggle";

class TestPointerEvent extends MouseEvent {
  pointerType = "mouse";
  isPrimary = true;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: vi.fn(() => []),
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => document.querySelector("input")),
  });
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function expectStaticSurface(element: Element) {
  expect(element.className).not.toMatch(/(?:^|\s)(?:[^\s]+:)*(?:transition-|animate-)/);
}

it("keeps badge tokens and link composition without CSS motion", async () => {
  await act(async () =>
    root.render(
      <Badge variant="outline" className="custom-badge" render={<a href="/activity" />}>
        Activity
      </Badge>,
    ),
  );
  const badge = container.querySelector<HTMLAnchorElement>('[data-slot="badge"]')!;
  expect(badge.tagName).toBe("A");
  expect(badge.getAttribute("href")).toBe("/activity");
  expect(badge.className).toContain("border-border");
  expect(badge.className).toContain("custom-badge");
  expectStaticSurface(badge);
});

it("keeps scroll viewport and scrollbar semantics without color transitions", async () => {
  await act(async () =>
    root.render(
      <ScrollArea aria-label="Activity">
        <p>Latest activity</p>
        <ScrollBar orientation="horizontal" keepMounted />
      </ScrollArea>,
    ),
  );
  expect(container.querySelector('[data-slot="scroll-area"]')?.getAttribute("aria-label")).toBe(
    "Activity",
  );
  for (const slot of ["scroll-area-viewport", "scroll-area-scrollbar"]) {
    const element = container.querySelector(`[data-slot="${slot}"]`)!;
    expect(element).not.toBeNull();
    expectStaticSurface(element);
  }
  expect(
    container
      .querySelector('[data-slot="scroll-area-scrollbar"]')
      ?.getAttribute("data-orientation"),
  ).toBe("horizontal");
});

it("keeps table row states without a hand-written color transition", async () => {
  await act(async () =>
    root.render(
      <Table>
        <TableBody>
          <TableRow data-state="selected">
            <TableCell>Selected activity</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    ),
  );
  const row = container.querySelector<HTMLTableRowElement>('[data-slot="table-row"]')!;
  expect(row.tagName).toBe("TR");
  expect(row.getAttribute("data-state")).toBe("selected");
  expect(row.className).toContain("data-[state=selected]:bg-muted");
  expectStaticSurface(row);
});

it("keeps controlled switch semantics and canonical thumb motion", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(<Switch checked={false} onCheckedChange={changed} aria-label="Notifications" />),
  );
  const control = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const thumb = control.querySelector<HTMLElement>("[data-beui-switch-thumb]")!;
  expectStaticSurface(control);
  expectStaticSurface(thumb);
  await act(async () => control.click());
  expect(changed.mock.calls[0]?.[0]).toBe(true);
  expect(control.getAttribute("aria-checked")).toBe("false");
});

it("keeps input-group focus delegation without a frame transition", async () => {
  await act(async () =>
    root.render(
      <InputGroup>
        <InputGroupInput aria-label="Search" />
        <InputGroupAddon>Search</InputGroupAddon>
      </InputGroup>,
    ),
  );
  const group = container.querySelector<HTMLElement>('[data-slot="input-group"]')!;
  const input = container.querySelector<HTMLInputElement>('[data-slot="input-group-control"]')!;
  const addon = container.querySelector<HTMLElement>('[data-slot="input-group-addon"]')!;
  expect(group.getAttribute("role")).toBe("group");
  expectStaticSurface(group);
  await act(async () => addon.click());
  expect(document.activeElement).toBe(input);
});

it("keeps OTP editing and uses a reduced-motion-aware BEUI caret", async () => {
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <InputOTP aria-label="Verification code" maxLength={3} onChange={vi.fn()}>
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
          </InputOTPGroup>
        </InputOTP>
      </MotionConfig>,
    ),
  );
  const input = container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
  expect(input.maxLength).toBe(3);
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "1");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.textContent).toContain("1");
  const slots = container.querySelectorAll<HTMLElement>('[data-slot="input-otp-slot"]');
  expect(slots).toHaveLength(3);
  for (const slot of slots) expectStaticSurface(slot);
  const caret = container.querySelector<HTMLElement>("[data-beui-otp-caret]");
  expect(caret).not.toBeNull();
  expect(caret?.getAttribute("aria-hidden")).toBe("true");
  expectStaticSurface(caret!);
  await vi.waitFor(() => expect(caret?.style.opacity).toBe("1"));
});

it("blinks the OTP fake caret through BEUI Motion", async () => {
  await act(async () =>
    root.render(
      <InputOTP autoFocus aria-label="Verification code" maxLength={3}>
        <InputOTPGroup>
          <InputOTPSlot index={0} />
          <InputOTPSlot index={1} />
          <InputOTPSlot index={2} />
        </InputOTPGroup>
      </InputOTP>,
    ),
  );
  const caret = container.querySelector<HTMLElement>("[data-beui-otp-caret]")!;
  expect(caret).not.toBeNull();
  expectStaticSurface(caret);
  await vi.waitFor(() => expect(caret.style.opacity).toBe("0"), { timeout: 2_000 });
});

it("keeps OTP slots fixed while editing and uses BEUI digit, caret and feedback motion", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <InputOTP
          aria-label="Verification code"
          maxLength={4}
          value="1"
          onChange={changed}
          status="error"
          errorMessage="Try another code"
        >
          <InputOTPGroup>
            {[0, 1, 2, 3].map((index) => (
              <InputOTPSlot key={index} index={index} />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </MotionConfig>,
    ),
  );
  const input = container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
  const first = container.querySelector<HTMLElement>('[data-slot="input-otp-slot"]')!;
  expect(first.textContent).toBe("1");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("Try another code");
  expect(first.querySelector("[data-beui-otp-digit]")).not.toBeNull();
  await act(async () => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
  });
  expect(changed).toHaveBeenLastCalledWith("12");
  expect(first.textContent).toBe("1");
  expect(container.querySelectorAll('[data-slot="input-otp-slot"]')[1]?.textContent).toBe("2");
  await act(async () => {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "" } });
    input.dispatchEvent(paste);
  });
  expect(changed).toHaveBeenCalledTimes(1);
});

it("draws BEUI success feedback and respects reduced motion", async () => {
  await act(async () =>
    root.render(
      <MotionConfig reducedMotion="always">
        <InputOTP aria-label="Verification code" maxLength={2} value="12" status="success">
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
          </InputOTPGroup>
        </InputOTP>
      </MotionConfig>,
    ),
  );
  const mark = container.querySelector("[data-beui-otp-success]");
  expect(mark).not.toBeNull();
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  const path = mark?.querySelector("path");
  expect(path?.style.opacity).toBe("1");
});

it("keeps Base UI toggle pressed state without CSS motion", async () => {
  await act(async () => root.render(<Toggle aria-label="Bold">Bold</Toggle>));
  const toggle = container.querySelector<HTMLButtonElement>('[data-slot="toggle"]')!;
  expectStaticSurface(toggle);
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
});

it("keeps checkbox refs and indeterminate semantics without competing motion", async () => {
  const ref = createRef<HTMLButtonElement>();
  await act(async () =>
    root.render(<Checkbox ref={ref} indeterminate aria-label="Select activity" />),
  );
  const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  const indicator = container.querySelector<HTMLElement>('[data-slot="checkbox-indicator"]')!;
  expect(ref.current).toBe(checkbox);
  expect(checkbox.getAttribute("aria-checked")).toBe("mixed");
  expect(checkbox.querySelector("[data-beui-checkmark]")).not.toBeNull();
  expectStaticSurface(checkbox);
  expectStaticSurface(indicator);
});
