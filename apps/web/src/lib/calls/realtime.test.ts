import { describe, expect, it, vi } from "vitest";
import type { WebCallPicture } from "./realtime.js";
import { createWebCallMedia } from "./realtime.js";

function fakePicture(stream: MediaStream | null = {} as MediaStream): WebCallPicture {
  return {
    stream,
    start: vi.fn(),
    setActivity: vi.fn(),
    stop: vi.fn(),
  };
}

describe("web call media", () => {
  it("shows the bot's picture as a live stream and follows its activity", async () => {
    const picture = fakePicture();
    const media = createWebCallMedia(() => picture);
    media.start();

    await vi.waitFor(() => expect(media.getSnapshot().status).toBe("live"));
    expect(media.getSnapshot().remoteStream).toBe(picture.stream);
    expect(picture.start).toHaveBeenCalledOnce();

    media.setActivity({ phase: "speaking", level: 0.7 });
    expect(picture.setActivity).toHaveBeenCalledWith({ phase: "speaking", level: 0.7 });

    media.stop();
    expect(picture.stop).toHaveBeenCalledOnce();
    expect(media.getSnapshot().remoteStream).toBeNull();
  });

  it("closes when this browser cannot capture a picture", async () => {
    const picture = fakePicture(null);
    const media = createWebCallMedia(() => picture);
    media.start();

    await vi.waitFor(() => expect(media.getSnapshot().status).toBe("closed"));
    expect((media.getSnapshot().error as Error).message).toContain("not supported");
    expect(picture.start).not.toHaveBeenCalled();
  });
});
