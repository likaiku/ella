// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import { MotionConfig } from "motion/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "./popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "./select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

it("keeps popover portal, accessible naming and Escape dismissal with a BEUI surface", async () => {
  await act(async () => {
    root.render(
      <Popover defaultOpen>
        <PopoverTrigger>Open preferences</PopoverTrigger>
        <PopoverContent>
          <PopoverTitle>Preferences</PopoverTitle>
          <PopoverDescription>Choose what appears.</PopoverDescription>
        </PopoverContent>
      </Popover>,
    );
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
  expect(popup?.closest("[data-base-ui-portal]")).not.toBeNull();
  expect(popup?.getAttribute("data-beui")).toBe("surface");
  expect(popup?.className).not.toContain("transition-");
  expect(popup?.getAttribute("aria-labelledby")).toBeTruthy();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull(),
  );
});

it("keeps menu, select and tooltip surfaces on BEUI without CSS transitions", async () => {
  await act(async () => {
    root.render(
      <>
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Duplicate</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Select defaultOpen>
          <SelectTrigger>Model</SelectTrigger>
          <SelectContent>
            <SelectItem value="one">One</SelectItem>
          </SelectContent>
        </Select>
        <Tooltip defaultOpen>
          <TooltipTrigger>Help</TooltipTrigger>
          <TooltipContent>More information</TooltipContent>
        </Tooltip>
      </>,
    );
  });
  for (const slot of ["dropdown-menu-content", "select-content", "tooltip-content"]) {
    const popup = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    expect(popup?.getAttribute("data-beui")).toBe("surface");
    expect(popup?.className).not.toContain("transition-");
  }
});

it("mounts an opening popover with BEUI entrance state from its Base UI open state", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Popover open={false}>
          <PopoverTrigger>Open preferences</PopoverTrigger>
          <PopoverContent>
            <PopoverTitle>Preferences</PopoverTitle>
            <PopoverDescription>Choose what appears.</PopoverDescription>
          </PopoverContent>
        </Popover>
      </MotionConfig>,
    );
  });
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Popover open>
          <PopoverTrigger>Open preferences</PopoverTrigger>
          <PopoverContent>
            <PopoverTitle>Preferences</PopoverTitle>
            <PopoverDescription>Choose what appears.</PopoverDescription>
          </PopoverContent>
        </Popover>
      </MotionConfig>,
    );
  });
  await act(async () => {
    await flush();
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
  expect(popup.getAttribute("data-open")).not.toBeNull();
  expect(popup.getAttribute("data-beui")).toBe("surface");
  expect(Number.isFinite(Number(popup.style.opacity))).toBe(true);
  expect(popup.style.transform).not.toBe("none");
  expect(popup.style.transform).toContain("scale(");
  expect(popup.style.transform).not.toContain("translateY(0px)");
  expect(popup.style.transform).not.toContain("scale(1)");
});

it("starts a sheet opening from its BaseUI open state instead of its transition status", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Sheet open={false}>
          <SheetContent side="bottom" showCloseButton={false}>
            <SheetTitle>Details</SheetTitle>
            <SheetDescription>Sheet body.</SheetDescription>
          </SheetContent>
        </Sheet>
      </MotionConfig>,
    );
  });
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Sheet open>
          <SheetContent side="bottom" showCloseButton={false}>
            <SheetTitle>Details</SheetTitle>
            <SheetDescription>Sheet body.</SheetDescription>
          </SheetContent>
        </Sheet>
      </MotionConfig>,
    );
  });
  await act(async () => {
    await flush();
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!;
  expect(popup.getAttribute("data-open")).not.toBeNull();
  expect(popup.getAttribute("data-beui")).toBe("surface");
  expect(popup.style.opacity).not.toBe("");
  expect(Number(popup.style.opacity)).toBeLessThanOrEqual(0.5);
  expect(popup.style.transform).not.toBe("none");
  expect(popup.style.transform).toContain("scale(");
  expect(popup.style.transform).not.toContain("translateY(0px)");
  expect(popup.style.transform).not.toContain("scale(1)");
});

it("keeps sheet height and BaseUI dismissal without motion in reduced-motion mode", async () => {
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="always">
        <Sheet defaultOpen>
          <SheetContent side="bottom" showCloseButton={false}>
            <SheetTitle>Details</SheetTitle>
            <SheetDescription>Sheet body.</SheetDescription>
          </SheetContent>
        </Sheet>
      </MotionConfig>,
    );
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!;
  const backdrop = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]')!;
  expect(popup.className).toContain("data-[side=bottom]:h-auto");
  expect(popup.className).toContain("data-[side=bottom]:bottom-0");
  expect(popup.getAttribute("data-beui")).toBe("surface");
  expect(backdrop.getAttribute("data-beui")).toBe("fade");
  expect(popup.style.transform).not.toContain("translate");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull());
});

it("keeps alert-dialog cancellation and focus containment with BEUI motion", async () => {
  await act(async () => {
    root.render(
      <AlertDialog defaultOpen>
        <AlertDialogTrigger>Delete draft</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>Delete draft?</AlertDialogTitle>
          <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          <AlertDialogCancel>Keep draft</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>,
    );
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]');
  const backdrop = document.querySelector<HTMLElement>('[data-slot="alert-dialog-overlay"]');
  expect(popup?.getAttribute("data-beui")).toBe("surface");
  expect(backdrop?.getAttribute("data-beui")).toBe("fade");
  expect(popup?.className).not.toContain("animate-in");
  await vi.waitFor(() => expect(popup?.contains(document.activeElement)).toBe(true));
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!.click();
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="alert-dialog-content"]')).toBeNull(),
  );
});

it("keeps dialog focus containment and dismissal with BEUI surface and backdrop motion", async () => {
  await act(async () => {
    root.render(
      <Dialog defaultOpen>
        <DialogTrigger>Open settings</DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Manage settings.</DialogDescription>
          <button type="button">Inside</button>
        </DialogContent>
      </Dialog>,
    );
  });
  const popup = document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
  const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
  expect(popup?.getAttribute("data-beui")).toBe("surface");
  expect(backdrop?.getAttribute("data-beui")).toBe("fade");
  expect(popup?.className).not.toContain("transition-");
  expect(backdrop?.className).not.toContain("transition-");
  await vi.waitFor(() => expect(popup?.contains(document.activeElement)).toBe(true));
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull());
});
