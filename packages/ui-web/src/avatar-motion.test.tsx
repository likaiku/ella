// @vitest-environment jsdom

import { MotionConfig } from "motion/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotAvatar, BotShapePreview } from "./bot-avatar.js";
import { LogoAvatar } from "./logo-avatar.js";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let reduced = false;
let media: MediaQueryList;
let observers: TestIntersectionObserver[];
let mediaListeners: Set<EventListener>;

class TestIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];
  visible = true;
  private callback: IntersectionObserverCallback;
  private targets = new Set<Element>();

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    observers.push(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  takeRecords() {
    return [];
  }
  setVisible(visible: boolean) {
    this.visible = visible;
    const entries = Array.from(this.targets, (target) => ({
      isIntersecting: visible,
      target,
    })) as IntersectionObserverEntry[];
    this.callback(entries, this);
  }
}

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(<MotionConfig reducedMotion={reduced ? "always" : "never"}>{node}</MotionConfig>);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  observers = [];
  reduced = false;
  mediaListeners = new Set();
  media = {
    get matches() {
      return reduced;
    },
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: (_type: string, listener: EventListener) => mediaListeners.add(listener),
    removeEventListener: (_type: string, listener: EventListener) =>
      mediaListeners.delete(listener),
    dispatchEvent: (event: Event) => {
      for (const listener of mediaListeners) listener(event);
      return true;
    },
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as MediaQueryList;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) =>
      query.includes("prefers-reduced-motion")
        ? media
        : { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    ),
  });
  vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("canonical avatar motion", () => {
  it("pulses working presence dots but holds the waiting cue still", async () => {
    await render(<BotAvatar color="#8B5CF6::shape_0" status="running" />);
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    const dot = container.querySelector<HTMLElement>(".ella-avatar-presence-dot")!;
    expect(dot.closest("[data-beui=pulse]")).not.toBeNull();
    await vi.waitFor(() => expect(dot.style.opacity).not.toBe(""));
    expect(dot.style.transform).toBe("");

    await render(<BotAvatar color="#8B5CF6::shape_0" status="waiting_input" />);
    const waiting = container.querySelector<HTMLElement>(".ella-avatar-presence-dot")!;
    expect(waiting.closest("[data-beui=pulse]")).toBeNull();
    expect(waiting.style.transform).toBe("");
  });

  it("keeps status cues and mascot transforms still under reduced motion", async () => {
    reduced = true;
    await render(
      <>
        <BotAvatar color="#8B5CF6::shape_0" status="running" />
        <LogoAvatar activity="working" />
        <BotAvatar color="#8B5CF6" status="running" />
      </>,
    );
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    for (const avatar of container.querySelectorAll<SVGElement>("[data-avatar-motion=true]")) {
      expect(avatar.dataset.paused).toBe("true");
    }
    const pulseDot = container.querySelector<HTMLElement>(".ella-avatar-presence-dot")!;
    expect(pulseDot.style.transform).toBe("");
    expect(container.querySelector(".logo-avatar-body")?.getAttribute("style")).not.toContain(
      "translate",
    );
    expect(
      container.querySelector(".ella-organic-avatar-body")?.getAttribute("style") ?? "",
    ).not.toMatch(/translate|rotate|scale/);
  });

  it("holds a sleeping mascot still with closed eyes", async () => {
    await render(<LogoAvatar activity="idle" asleep />);
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    const avatar = container.querySelector<SVGSVGElement>(".ella-logo-avatar")!;
    expect(avatar.dataset.paused).toBe("true");
    await vi.waitFor(() =>
      expect(
        container.querySelector<SVGGElement>(".logo-avatar-eye-lid")?.style.transform,
      ).toContain("scaleY(0.06)"),
    );
  });

  it("pauses every avatar track when its observer reports it offscreen", async () => {
    await render(
      <>
        <BotAvatar color="data:image/png;base64,abc" status="running" />
        <LogoAvatar activity="working" />
        <BotAvatar color="#8B5CF6" status="running" />
        <BotAvatar color="#8B5CF6::shape_0" status="running" />
        <BotAvatar color="#8B5CF6" status="failed" />
      </>,
    );
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    await vi.waitFor(() => expect(container.querySelector("[data-paused=false]")).not.toBeNull());
    await act(async () => {
      for (const observer of observers) observer.setVisible(false);
    });
    for (const avatar of container.querySelectorAll<Element>("[data-avatar-motion=true]")) {
      expect(avatar.getAttribute("data-paused")).toBe("true");
    }
    expect(
      container
        .querySelector('.ella-bot-avatar[data-presence="failed"]')
        ?.getAttribute("data-paused"),
    ).toBe("true");
    expect(container.querySelector(".ella-bot-avatar-picture")?.getAttribute("data-paused")).toBe(
      "true",
    );
    expect(
      container.querySelector(".ella-bot-avatar-ring-working")?.closest("[data-paused=true]"),
    ).not.toBeNull();
    expect(
      container.querySelector(".ella-avatar-presence")?.closest("[data-paused=true]"),
    ).not.toBeNull();
  });

  it("moves the logo gaze toward a mouse pointer with BEUI spring motion", async () => {
    await render(<LogoAvatar activity="working" size={40} label="Working" />);
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    const avatar = container.querySelector<SVGSVGElement>(".ella-logo-avatar")!;
    await act(async () => {
      avatar.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: 30,
          clientY: 20,
        }),
      );
    });
    await vi.waitFor(() =>
      expect(container.querySelector<SVGGElement>(".logo-avatar-gaze")?.style.transform).toContain(
        "translateX",
      ),
    );
    expect(avatar.style.getPropertyValue("--logo-pointer-x")).toBe("");
    await act(async () => {
      avatar.dispatchEvent(
        new PointerEvent("pointerleave", { bubbles: true, pointerType: "mouse" }),
      );
    });
  });

  it("crossfades live logo activities without replacing the mascot geometry", async () => {
    await render(<LogoAvatar activity="idle" label="Idle" />);
    await act(async () => {
      for (const observer of observers) observer.setVisible(true);
    });
    await render(<LogoAvatar activity="reading" label="Reading" />);
    await vi.waitFor(() =>
      expect(container.querySelectorAll(".logo-avatar-layer")).toHaveLength(2),
    );
    expect(container.querySelector("[data-logo-layer][data-activity=reading]")).not.toBeNull();
    expect(container.querySelector(".logo-avatar-book")).not.toBeNull();
    expect(container.querySelector("image")).toBeNull();
  });

  it("uses the shared BEUI button for shape selection and its press spring", async () => {
    const onClick = vi.fn();
    await render(<BotShapePreview shapeIndex={0} color="#8B5CF6" selected onClick={onClick} />);
    const button = container.querySelector("button")!;
    expect(button.dataset.beui).toBe("button");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
      );
    });
    await vi.waitFor(() => expect(button.style.transform).toContain("scale"));
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("does not spring a selected shape under reduced motion", async () => {
    reduced = true;
    await render(
      <BotShapePreview shapeIndex={0} color="#8B5CF6" selected onClick={() => undefined} />,
    );
    const button = container.querySelector("button")!;
    await act(async () => {
      button.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
      );
    });
    expect(button.style.transform).toBe("");
  });
});
