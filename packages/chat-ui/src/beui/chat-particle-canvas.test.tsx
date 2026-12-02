// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BeuiChatParticleCanvas } from "./chat-particle-canvas.js";

function canvasContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    lineWidth: 0,
    lineCap: "butt",
    strokeStyle: "",
  };
}

function mount(reducedMotion: boolean) {
  const context = canvasContext();
  const frames: FrameRequestCallback[] = [];
  let frameId = 0;
  let preference = reducedMotion;
  let change: (() => void) | undefined;
  const add = vi.fn((_name: string, callback: () => void) => {
    change = callback;
  });
  const remove = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 390,
    height: 844,
  } as DOMRect);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return preference;
      },
      addEventListener: add,
      removeEventListener: remove,
    })),
  );
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    frameId += 1;
    return frameId;
  });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const observer = { observe: vi.fn(), disconnect: vi.fn() };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observer.observe;
      disconnect = observer.disconnect;
    },
  );
  const onUnavailable = vi.fn();
  const canvasRef = { current: null as HTMLCanvasElement | null };
  const cursor = { current: null };
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <BeuiChatParticleCanvas
        canvasRef={canvasRef}
        cursor={cursor}
        onUnavailable={onUnavailable}
      />,
    );
  });
  return {
    context,
    frames,
    add,
    remove,
    cancel,
    onUnavailable,
    canvasRef,
    cursor,
    observer,
    root,
    setPreference(next: boolean) {
      preference = next;
      act(() => change?.());
    },
  };
}

describe("BEUI chat particle canvas", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws a still field without scheduling frames when reduced motion is requested", () => {
    const ui = mount(true);

    expect(ui.canvasRef.current?.width).toBe(390);
    expect(ui.canvasRef.current?.height).toBe(844);
    expect(ui.context.clearRect).toHaveBeenCalledOnce();
    expect(ui.context.stroke).toHaveBeenCalled();
    expect(window.requestAnimationFrame).not.toHaveBeenCalled();
    expect(ui.add).toHaveBeenCalledWith("change", expect.any(Function));

    act(() => ui.root.unmount());
    expect(ui.remove).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("pauses and resumes the animation when the motion preference changes", () => {
    const ui = mount(false);
    expect(ui.frames).toHaveLength(1);
    act(() => ui.frames.shift()?.(100));
    expect(ui.frames).toHaveLength(1);

    ui.setPreference(true);
    expect(ui.cancel).toHaveBeenCalledWith(2);
    const stillDraws = ui.context.clearRect.mock.calls.length;
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(2);

    ui.setPreference(false);
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(3);
    act(() => ui.frames.shift()?.(200));
    expect(ui.context.clearRect.mock.calls.length).toBeGreaterThan(stillDraws);
    act(() => ui.root.unmount());
  });

  it("cancels its frame and disconnects observation when unmounted", () => {
    const ui = mount(false);
    expect(ui.observer.observe).toHaveBeenCalledWith(ui.canvasRef.current);

    act(() => ui.root.unmount());
    expect(ui.cancel).toHaveBeenCalled();
    expect(ui.remove).toHaveBeenCalledOnce();
    expect(ui.observer.disconnect).toHaveBeenCalledOnce();
  });
});
