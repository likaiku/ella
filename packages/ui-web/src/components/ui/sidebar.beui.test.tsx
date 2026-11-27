// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "./sidebar";

class TestPointerEvent extends MouseEvent {
  pointerType = "mouse";
  isPrimary = true;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let viewportWidth: number;
let reducedMotion: boolean;
const reducedMotionListeners = new Set<() => void>();

function setReducedMotion(value: boolean) {
  reducedMotion = value;
  for (const listener of reducedMotionListeners) listener();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  viewportWidth = 1024;
  setReducedMotion(false);
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    get: () => viewportWidth,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      get matches() {
        return (
          query.includes("hover: hover") ||
          (query.includes("prefers-reduced-motion") && reducedMotion) ||
          (!query.includes("prefers-reduced-motion") && viewportWidth < 768)
        );
      },
      media: query,
      addEventListener(type: string, listener: () => void) {
        if (type === "change" && query.includes("prefers-reduced-motion")) {
          reducedMotionListeners.add(listener);
        }
      },
      removeEventListener(type: string, listener: () => void) {
        if (type === "change" && query.includes("prefers-reduced-motion")) {
          reducedMotionListeners.delete(listener);
        }
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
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

async function render(node: ReactNode) {
  await act(async () => root.render(node));
}

function DesktopSidebar({
  open,
  onOpenChange,
  collapsible = "offcanvas",
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  collapsible?: "offcanvas" | "icon";
}) {
  return (
    <SidebarProvider open={open} onOpenChange={onOpenChange}>
      <Sidebar collapsible={collapsible}>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Workspace</SidebarGroupLabel>
            <SidebarGroupAction aria-label="Add workspace">+</SidebarGroupAction>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive tooltip="Projects">
                  <span aria-hidden="true">P</span>
                  <span>Projects</span>
                </SidebarMenuButton>
                <SidebarMenuAction aria-label="Project options">...</SidebarMenuAction>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarRail />
      </Sidebar>
      <SidebarTrigger />
    </SidebarProvider>
  );
}

it("renders every sidebar button through the BEUI button primitive and keeps activation", async () => {
  const changed = vi.fn();
  await render(
    <MotionConfig reducedMotion="never">
      <DesktopSidebar open onOpenChange={changed} />
    </MotionConfig>,
  );
  const trigger = container.querySelector<HTMLButtonElement>('[data-slot="sidebar-trigger"]')!;
  const rail = container.querySelector<HTMLButtonElement>('[data-slot="sidebar-rail"]')!;
  const groupAction = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-group-action"]',
  )!;
  const menuButton = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-menu-button"]',
  )!;
  const menuAction = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-menu-action"]',
  )!;

  for (const button of [trigger, rail, groupAction, menuButton, menuAction]) {
    expect(button.getAttribute("data-beui")).toBe("button");
    expect(button.type).toBe("button");
  }
  expect(rail.tabIndex).toBe(-1);
  expect(rail.getAttribute("aria-label")).toBe("Toggle Sidebar");
  expect(groupAction.getAttribute("aria-label")).toBe("Add workspace");
  expect(menuAction.getAttribute("aria-label")).toBe("Project options");

  await act(async () => rail.click());
  expect(changed).toHaveBeenLastCalledWith(false);
  await act(async () => menuButton.click());
  expect(menuButton.getAttribute("data-active")).not.toBeNull();
  await act(async () => {
    menuAction.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true, button: 0 }));
  });
  await vi.waitFor(() => expect(menuAction.style.transform).toContain("scale"));
  await act(async () => {
    menuAction.dispatchEvent(new TestPointerEvent("pointerup", { bubbles: true, button: 0 }));
  });
});

it("keeps icon-collapsed labels and actions accessible while preserving the tooltip", async () => {
  await render(
    <MotionConfig reducedMotion="never">
      <DesktopSidebar open={false} collapsible="icon" />
    </MotionConfig>,
  );
  const label = container.querySelector<HTMLElement>('[data-slot="sidebar-group-label"]')!;
  const groupAction = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-group-action"]',
  )!;
  const menuAction = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-menu-action"]',
  )!;
  const menuButton = container.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar-menu-button"]',
  )!;
  expect(label.getAttribute("aria-hidden")).toBe("true");
  expect(groupAction.className).toContain("group-data-[collapsible=icon]:hidden");
  expect(menuAction.className).toContain("group-data-[collapsible=icon]:hidden");
  expect(menuButton.textContent).toContain("Projects");
  expect(menuButton.getAttribute("aria-current")).toBe("page");
  await act(async () => menuButton.focus());
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toContain(
      "Projects",
    ),
  );
});

it("springs the desktop gap and panel width to the collapsed boundary", async () => {
  await render(
    <MotionConfig reducedMotion="never">
      <DesktopSidebar open />
    </MotionConfig>,
  );
  const gap = container.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
  const panel = container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  expect(gap.getAttribute("data-beui")).toBe("sidebar-gap");
  expect(panel.getAttribute("data-beui")).toBe("sidebar-panel");
  expect(gap.className).not.toContain("transition-[width]");
  expect(panel.className).not.toContain("transition-[left,right,width]");

  await render(
    <MotionConfig reducedMotion="never">
      <DesktopSidebar open={false} />
    </MotionConfig>,
  );
  await vi.waitFor(
    () => {
      expect(Number.parseFloat(gap.style.width)).toBe(0);
      expect(Number.parseFloat(panel.style.width)).toBe(0);
    },
    { timeout: 5000 },
  );
  expect(container.querySelector('[data-slot="sidebar"]')?.getAttribute("data-state")).toBe(
    "collapsed",
  );
});

it("collapses immediately without spatial motion when reduced motion is requested", async () => {
  setReducedMotion(true);
  await render(
    <MotionConfig reducedMotion="always">
      <DesktopSidebar open />
    </MotionConfig>,
  );
  await render(
    <MotionConfig reducedMotion="always">
      <DesktopSidebar open={false} />
    </MotionConfig>,
  );
  const gap = container.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
  const panel = container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  const inner = container.querySelector<HTMLElement>('[data-slot="sidebar-inner"]')!;
  expect(Number.parseFloat(gap.style.width)).toBe(0);
  expect(Number.parseFloat(panel.style.width)).toBe(0);
  expect(inner.style.transform).not.toContain("translateX");
});

it("moves one shared-layout active background and preserves native link rendering", async () => {
  function Menu({ secondActive = false }: { secondActive?: boolean }) {
    return (
      <SidebarProvider defaultOpen>
        <Sidebar collapsible="none">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={!secondActive}>First</SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={secondActive}>Second</SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuSubButton render={<a href="/native" data-native-link="true" />}>
                Native destination
              </SidebarMenuSubButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <SidebarMenuSub>
            <li>
              <SidebarMenuSubButton href="/default-link">Default destination</SidebarMenuSubButton>
            </li>
          </SidebarMenuSub>
        </Sidebar>
      </SidebarProvider>
    );
  }

  await render(<Menu />);
  const buttons = container.querySelectorAll<HTMLButtonElement>(
    '[data-slot="sidebar-menu-button"]',
  );
  expect(buttons[0]?.querySelector('[data-beui="sidebar-active-indicator"]')).not.toBeNull();
  expect(buttons[1]?.querySelector('[data-beui="sidebar-active-indicator"]')).toBeNull();
  const native = container.querySelector<HTMLAnchorElement>('[data-native-link="true"]')!;
  expect(native.getAttribute("href")).toBe("/native");
  expect(native.textContent).toBe("Native destination");
  const defaultLink = container.querySelector<HTMLAnchorElement>('a[href="/default-link"]')!;
  expect(defaultLink.getAttribute("data-beui")).toBe("sidebar-link");

  await render(<Menu secondActive />);
  expect(buttons[0]?.querySelector('[data-beui="sidebar-active-indicator"]')).toBeNull();
  expect(buttons[1]?.querySelector('[data-beui="sidebar-active-indicator"]')).not.toBeNull();
  expect(container.querySelectorAll('[data-beui="sidebar-active-indicator"]')).toHaveLength(1);
});

it("keeps the responsive Base UI drawer, focus containment and Escape dismissal", async () => {
  viewportWidth = 390;
  await render(
    <MotionConfig reducedMotion="never">
      <SidebarProvider defaultOpen={false}>
        <Sidebar collapsible="icon" side="left">
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Mobile section</SidebarGroupLabel>
              <SidebarMenuButton>Mobile destination</SidebarMenuButton>
            </SidebarGroup>
          </SidebarContent>
        </Sidebar>
        <SidebarTrigger />
      </SidebarProvider>
    </MotionConfig>,
  );
  const trigger = container.querySelector<HTMLButtonElement>('[data-slot="sidebar-trigger"]')!;
  expect(window.innerWidth).toBe(390);
  expect(container.querySelector('[data-slot="sidebar-container"]')).toBeNull();
  await act(async () => trigger.click());
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][role="dialog"]')).not.toBeNull(),
  );
  const drawer = document.querySelector<HTMLElement>('[data-mobile="true"][role="dialog"]')!;
  expect(drawer.getAttribute("role")).toBe("dialog");
  expect(drawer.getAttribute("data-mobile")).toBe("true");
  expect(drawer.getAttribute("data-beui")).toBe("surface");
  expect(
    drawer.querySelector('[data-slot="sidebar-group-label"]')?.getAttribute("aria-hidden"),
  ).toBe("false");
  expect(drawer.textContent).toContain("Mobile destination");
  await vi.waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true));
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][role="dialog"]')).toBeNull(),
  );
});
