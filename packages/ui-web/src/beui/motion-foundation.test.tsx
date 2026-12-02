// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import type { AnimationEvent as ReactAnimationEvent, DragEvent as ReactDragEvent } from "react";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button } from "../components/ui/button.js";
import { Card } from "../components/ui/card.js";
import { Spinner } from "../components/ui/spinner.js";
import { beuiStartViewTransition } from "./motion.js";

// React registers animation event listeners when react-dom is imported, before test hooks run.
const { TestAnimationEvent, originalAnimationEvent, hadAnimationEvent } = vi.hoisted(() => {
  class TestAnimationEvent extends Event {
    animationName: string;

    constructor(type: string, init: AnimationEventInit = {}) {
      super(type, init);
      this.animationName = init.animationName ?? "";
    }
  }

  const originalAnimationEvent = globalThis.AnimationEvent;
  const hadAnimationEvent = "AnimationEvent" in globalThis;
  vi.stubGlobal("AnimationEvent", TestAnimationEvent);
  return { TestAnimationEvent, originalAnimationEvent, hadAnimationEvent };
});

class TestPointerEvent extends MouseEvent {
  pointerType: string;
  isPrimary: boolean;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "mouse";
    this.isPrimary = init.isPrimary ?? true;
  }
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("hover: hover"),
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
  vi.stubGlobal("AnimationEvent", TestAnimationEvent);
});

afterAll(() => {
  if (hadAnimationEvent) {
    vi.stubGlobal("AnimationEvent", originalAnimationEvent);
  } else {
    Reflect.deleteProperty(globalThis, "AnimationEvent");
  }
});

it("honors the system reduced-motion preference without a MotionConfig", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  await act(async () => {
    root.render(<Spinner />);
  });
  const spinner = container.querySelector<SVGSVGElement>('[data-slot="spinner"]')!;
  await vi.waitFor(() => expect(spinner.style.opacity).not.toBe(""));
  expect(spinner.style.transform).toBe("");
});

it("updates BEUI motion when the system reduced-motion preference changes", async () => {
  let reduced = false;
  let change: (() => void) | undefined;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion") && reduced,
      media: query,
      addEventListener: vi.fn((type: string, listener: () => void) => {
        if (type === "change" && query.includes("prefers-reduced-motion")) change = listener;
      }),
      removeEventListener: vi.fn(),
    })),
  });
  await act(async () => {
    root.render(<Spinner />);
  });
  const spinner = container.querySelector<SVGSVGElement>('[data-slot="spinner"]')!;
  await vi.waitFor(() => expect(spinner.style.transform).toContain("rotate"));
  await act(async () => {
    reduced = true;
    change?.();
  });
  await vi.waitFor(() => expect(spinner.style.opacity).not.toBe(""));
});

it("runs view-transition updates immediately when reduced motion is requested", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: true })),
  });
  const start = vi.fn();
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
  const update = vi.fn(async () => {});
  await beuiStartViewTransition(update);
  expect(update).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  Reflect.deleteProperty(document, "startViewTransition");
});

it("delegates animated view transitions to the BEUI adapter", async () => {
  const transition = { ready: Promise.resolve(), finished: Promise.resolve() };
  const start = vi.fn((_update: () => void | Promise<void>) => transition);
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
  const update = vi.fn(async () => {});
  expect(await beuiStartViewTransition(update)).toBe(transition);
  expect(start).toHaveBeenCalledOnce();
  expect(start.mock.calls[0]![0]).toBe(update);
  Reflect.deleteProperty(document, "startViewTransition");
});

it("springs an Ella button down on a primary pointer press without taking keyboard focus", async () => {
  const ref = createRef<HTMLButtonElement>();
  const onPointerDown = vi.fn();
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Button ref={ref} onPointerDown={onPointerDown}>
          Save
        </Button>
      </MotionConfig>,
    );
  });
  const button = container.querySelector("button")!;
  button.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true, button: 0 }));
  await vi.waitFor(() => expect(button.style.transform).toContain("scale"));
  expect(onPointerDown).toHaveBeenCalledOnce();
  expect(ref.current).toBe(button);
  expect(document.activeElement).not.toBe(button);
  button.dispatchEvent(new TestPointerEvent("pointerup", { bubbles: true, button: 0 }));
});

it("forwards DOM animation events and the ref through BEUI button motion", async () => {
  const ref = createRef<HTMLButtonElement>();
  const onAnimationStart = vi.fn<(event: ReactAnimationEvent<HTMLButtonElement>) => void>();
  const onAnimationEnd = vi.fn<(event: ReactAnimationEvent<HTMLButtonElement>) => void>();
  const onAnimationIteration = vi.fn<(event: ReactAnimationEvent<HTMLButtonElement>) => void>();
  await act(async () => {
    root.render(
      <Button
        ref={ref}
        onAnimationStart={onAnimationStart}
        onAnimationEnd={onAnimationEnd}
        onAnimationIteration={onAnimationIteration}
      >
        Save
      </Button>,
    );
  });
  const button = container.querySelector("button")!;
  const start = new AnimationEvent("animationstart", { bubbles: true, animationName: "press" });
  const end = new AnimationEvent("animationend", { bubbles: true, animationName: "press" });
  const iteration = new AnimationEvent("animationiteration", {
    bubbles: true,
    animationName: "press",
  });
  await act(async () => {
    button.dispatchEvent(start);
    button.dispatchEvent(end);
    button.dispatchEvent(iteration);
  });
  expect(onAnimationStart).toHaveBeenCalledOnce();
  expect(onAnimationEnd).toHaveBeenCalledOnce();
  expect(onAnimationIteration).toHaveBeenCalledOnce();
  expect(onAnimationStart.mock.calls[0]?.[0].nativeEvent).toBe(start);
  expect(onAnimationEnd.mock.calls[0]?.[0].nativeEvent).toBe(end);
  expect(onAnimationIteration.mock.calls[0]?.[0].nativeEvent).toBe(iteration);
  expect(ref.current).toBe(button);
});

it("keeps DOM drag handlers distinct from Motion gesture callbacks", async () => {
  const onDrag = vi.fn<(event: ReactDragEvent<HTMLButtonElement>) => void>();
  const onDragStart = vi.fn<(event: ReactDragEvent<HTMLButtonElement>) => void>();
  const onDragEnd = vi.fn<(event: ReactDragEvent<HTMLButtonElement>) => void>();
  await act(async () => {
    root.render(
      <Button onDrag={onDrag} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        Save
      </Button>,
    );
  });
  const button = container.querySelector("button")!;
  const drag = new Event("drag", { bubbles: true });
  const start = new Event("dragstart", { bubbles: true });
  const end = new Event("dragend", { bubbles: true });
  await act(async () => {
    button.dispatchEvent(drag);
    button.dispatchEvent(start);
    button.dispatchEvent(end);
  });
  expect(onDrag).toHaveBeenCalledOnce();
  expect(onDragStart).toHaveBeenCalledOnce();
  expect(onDragEnd).toHaveBeenCalledOnce();
  expect(onDrag.mock.calls[0]?.[0].nativeEvent).toBe(drag);
  expect(onDragStart.mock.calls[0]?.[0].nativeEvent).toBe(start);
  expect(onDragEnd.mock.calls[0]?.[0].nativeEvent).toBe(end);
});

it("keeps button press feedback off when reduced motion is requested", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="always">
        <Button>Save</Button>
      </MotionConfig>,
    );
  });
  const button = container.querySelector("button")!;
  await act(async () => {
    button.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true, button: 0 }));
  });
  expect(button.style.transform).toBe("");
});

it("exposes selected state and BEUI press feedback on an interactive card", async () => {
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="never">
        <Card interactive selected data-testid="choice">
          Choice
        </Card>
      </MotionConfig>,
    );
  });
  const card = container.querySelector<HTMLElement>('[data-testid="choice"]')!;
  expect(card.dataset.selected).toBe("true");
  expect(card.tabIndex).toBe(-1);
  card.dispatchEvent(new TestPointerEvent("pointerdown", { bubbles: true, button: 0 }));
  await vi.waitFor(() => expect(card.style.transform).toContain("scale"));
  card.dispatchEvent(new TestPointerEvent("pointerup", { bubbles: true, button: 0 }));
});

it("forwards DOM animation events and the ref through an interactive card", async () => {
  const ref = createRef<HTMLDivElement>();
  const onAnimationStart = vi.fn<(event: ReactAnimationEvent<HTMLDivElement>) => void>();
  const onAnimationEnd = vi.fn<(event: ReactAnimationEvent<HTMLDivElement>) => void>();
  const onAnimationIteration = vi.fn<(event: ReactAnimationEvent<HTMLDivElement>) => void>();
  await act(async () => {
    root.render(
      <Card
        ref={ref}
        interactive
        onAnimationStart={onAnimationStart}
        onAnimationEnd={onAnimationEnd}
        onAnimationIteration={onAnimationIteration}
      >
        Choice
      </Card>,
    );
  });
  const card = container.querySelector<HTMLDivElement>('[data-slot="card"]')!;
  const start = new AnimationEvent("animationstart", { bubbles: true, animationName: "press" });
  const end = new AnimationEvent("animationend", { bubbles: true, animationName: "press" });
  const iteration = new AnimationEvent("animationiteration", {
    bubbles: true,
    animationName: "press",
  });
  await act(async () => {
    card.dispatchEvent(start);
    card.dispatchEvent(end);
    card.dispatchEvent(iteration);
  });
  expect(onAnimationStart).toHaveBeenCalledOnce();
  expect(onAnimationEnd).toHaveBeenCalledOnce();
  expect(onAnimationIteration).toHaveBeenCalledOnce();
  expect(onAnimationStart.mock.calls[0]?.[0].nativeEvent).toBe(start);
  expect(onAnimationEnd.mock.calls[0]?.[0].nativeEvent).toBe(end);
  expect(onAnimationIteration.mock.calls[0]?.[0].nativeEvent).toBe(iteration);
  expect(ref.current).toBe(card);
});

it("renders the BEUI spinner geometry and keeps its accessible label", async () => {
  const ref = createRef<SVGSVGElement>();
  await act(async () => {
    root.render(
      <MotionConfig reducedMotion="always">
        <Spinner ref={ref} aria-label="Loading bots" />
      </MotionConfig>,
    );
  });
  const spinner = container.querySelector("svg")!;
  expect(spinner.getAttribute("role")).toBe("status");
  expect(spinner.getAttribute("aria-label")).toBe("Loading bots");
  expect(spinner.querySelector("circle")).not.toBeNull();
  expect(ref.current).toBe(spinner);
  expect(spinner.style.transform).not.toContain("rotate");
});

it("consumes numeric spinner speed without losing SVG size attributes", async () => {
  await act(async () => {
    root.render(<Spinner speed={2} width="2em" height="2em" />);
  });
  const spinner = container.querySelector("svg")!;
  expect(spinner.getAttribute("speed")).toBeNull();
  expect(spinner.getAttribute("width")).toBe("2em");
  expect(spinner.getAttribute("height")).toBe("2em");
});
