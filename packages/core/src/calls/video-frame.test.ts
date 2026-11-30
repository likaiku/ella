import { describe, expect, it } from "vitest";
import {
  CALL_CAMERA_CONSTRAINTS,
  CALL_FRAME_MAX_EDGE,
  callFrameNonce,
  callFrameSize,
} from "./video-frame.js";

describe("call frame size", () => {
  it("keeps a small frame as it is", () => {
    expect(callFrameSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it("fits a wide frame by its long edge", () => {
    expect(callFrameSize(1920, 1080)).toEqual({ width: CALL_FRAME_MAX_EDGE, height: 432 });
  });

  it("fits a portrait frame by its long edge", () => {
    expect(callFrameSize(1080, 1920)).toEqual({ width: 432, height: CALL_FRAME_MAX_EDGE });
  });

  it("never rounds a frame down to nothing", () => {
    expect(callFrameSize(10_000, 1)).toEqual({ width: CALL_FRAME_MAX_EDGE, height: 1 });
  });
});

describe("call camera constraints", () => {
  it("asks for the front camera without the microphone", () => {
    expect(CALL_CAMERA_CONSTRAINTS).toEqual({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
  });
});

describe("call frame nonce", () => {
  it("names the call and the turn", () => {
    expect(callFrameNonce("call-1", 3)).toBe("call-frame:call-1:3");
  });

  it("refuses a call id that would blur the nonce format", () => {
    expect(() => callFrameNonce("call:1", 1)).toThrow();
  });
});
