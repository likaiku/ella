// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { BeuiAvatarCallPicture } from "./avatar-call-picture.js";

function canvasContext() {
  const gradient = { addColorStop: vi.fn() };
  return {
    fillStyle: "",
    lineWidth: 0,
    lineCap: "butt",
    strokeStyle: "",
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    beginPath: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
  };
}

describe("BEUI avatar call picture", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "captureStream");
  });

  it("draws activity through the adapter and cancels its frame when the call stops", () => {
    const context = canvasContext();
    const frames: FrameRequestCallback[] = [];
    let frameId = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
      configurable: true,
      value: vi.fn(() => ({ getTracks: () => [] })),
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      frameId += 1;
      return frameId;
    });
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const picture = new BeuiAvatarCallPicture();

    expect(picture.stream).not.toBeNull();
    picture.start();
    picture.setActivity({ phase: "speaking", level: 0.7 });
    expect(context.arc).toHaveBeenCalledTimes(2);
    frames.shift()?.(1000);
    expect(context.arc).toHaveBeenCalledTimes(6);
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(2);

    picture.stop();
    expect(cancel).toHaveBeenCalledWith(2);
    const afterStop = vi.mocked(window.requestAnimationFrame).mock.calls.length;
    picture.start();
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(afterStop + 1);
  });

  it("keeps a still picture when reduced motion is requested", () => {
    const context = canvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const frame = vi.spyOn(window, "requestAnimationFrame");
    const add = vi.fn();
    const remove = vi.fn();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: add, removeEventListener: remove })),
    );
    const picture = new BeuiAvatarCallPicture();

    picture.start();
    picture.setActivity({ phase: "thinking", level: 0 });
    expect(context.fillRect).toHaveBeenCalledTimes(4);
    expect(frame).not.toHaveBeenCalled();
    picture.stop();
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});
