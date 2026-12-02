// @vitest-environment jsdom
import { deferred } from "@ella/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallCamera } from "./camera";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));
vi.mock("../query/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));

const getUserMedia = vi.fn();

function cameraStream() {
  const track = { stop: vi.fn() };
  return { stream: { getTracks: () => [track] } as unknown as MediaStream, track };
}

let camera: CallCamera;
beforeEach(() => {
  getUserMedia.mockReset();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  camera = new CallCamera();
});
afterEach(() => {
  camera.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("call camera", () => {
  it("opens the front camera as video only", async () => {
    const { stream } = cameraStream();
    getUserMedia.mockResolvedValue(stream);

    await expect(camera.start()).resolves.toEqual({ stream, error: null });
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    expect(camera.active).toBe(true);
  });

  it("reports why the camera could not be opened", async () => {
    getUserMedia.mockRejectedValue(new Error("denied"));

    await expect(camera.start()).resolves.toEqual({ stream: null, error: "Camera failed" });
    expect(camera.active).toBe(false);
  });

  it("stops a stream granted after the call already ended", async () => {
    const { stream, track } = cameraStream();
    const grant = deferred<MediaStream>();
    getUserMedia.mockReturnValue(grant.promise);

    const started = camera.start();
    camera.stop();
    grant.resolve(stream);

    await started;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(camera.active).toBe(false);
  });

  it("stops every track when the call ends", async () => {
    const { stream, track } = cameraStream();
    getUserMedia.mockResolvedValue(stream);
    await camera.start();

    camera.stop();

    expect(track.stop).toHaveBeenCalledOnce();
    expect(camera.state).toEqual({ stream: null, error: null });
  });

  it("has no frame before the camera is on", () => {
    expect(camera.snapshotFrame()).toBeNull();
  });

  it("takes a JPEG of the current frame at the call size", async () => {
    const { stream } = cameraStream();
    getUserMedia.mockResolvedValue(stream);
    await camera.start();
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1920);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(1080);
    const context = { drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/jpeg;base64,aGk=",
    );

    expect(camera.snapshotFrame()).toEqual({ base64: "aGk=", mimeType: "image/jpeg" });
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 0, 0, 768, 432);
  });
});
