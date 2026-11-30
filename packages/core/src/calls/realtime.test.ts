import { describe, expect, it, vi } from "vitest";
import type {
  RealtimeCallActivity,
  RealtimeCallConnection,
  RealtimeCallHandlers,
  RealtimeCallProvider,
} from "./realtime.js";
import { createRealtimeCallMedia } from "./realtime.js";

type Stream = { id: string };

function fakeProvider() {
  let handlers!: RealtimeCallHandlers<Stream>;
  const connection: RealtimeCallConnection<Stream> = {
    setLocalStream: vi.fn(),
    setActivity: vi.fn(),
    close: vi.fn(),
  };
  let resolve!: (value: RealtimeCallConnection<Stream>) => void;
  const provider: RealtimeCallProvider<Stream> = {
    descriptor: { id: "test", remote: "avatar", localVideo: true },
    connect(next) {
      handlers = next;
      return new Promise((done) => {
        resolve = done;
      });
    },
  };
  return {
    provider,
    connection,
    handlers: () => handlers,
    resolve: (value: RealtimeCallConnection<Stream>) => resolve(value),
  };
}

describe("realtime call media", () => {
  it("moves from idle to live with the bot's picture and passes activity on", async () => {
    const fake = fakeProvider();
    const media = createRealtimeCallMedia(fake.provider);
    expect(media.getSnapshot()).toEqual({
      status: "idle",
      remoteStream: null,
      localStream: null,
      error: null,
    });

    media.start();
    expect(media.getSnapshot().status).toBe("connecting");
    fake.resolve(fake.connection);
    await Promise.resolve();

    fake.handlers().onStatus("live");
    const picture = { id: "bot-picture" };
    fake.handlers().onRemoteStream(picture);
    const activity: RealtimeCallActivity = { phase: "speaking", level: 0.8 };
    media.setActivity(activity);
    media.setLocalStream({ id: "camera" });

    expect(media.getSnapshot()).toEqual({
      status: "live",
      remoteStream: picture,
      localStream: { id: "camera" },
      error: null,
    });
    expect(fake.connection.setActivity).toHaveBeenCalledWith(activity);
    expect(fake.connection.setLocalStream).toHaveBeenCalledWith({ id: "camera" });
  });

  it("closes the connection handed back after the call stopped", async () => {
    const fake = fakeProvider();
    const media = createRealtimeCallMedia(fake.provider);
    media.start();
    media.stop();
    fake.resolve(fake.connection);
    await Promise.resolve();

    expect(fake.connection.close).toHaveBeenCalledOnce();
    expect(media.getSnapshot().status).toBe("closed");
  });

  it("lets a failed connect close the media without throwing", async () => {
    const media = createRealtimeCallMedia<Stream>({
      descriptor: { id: "test", remote: "avatar", localVideo: true },
      connect: async () => {
        throw new Error("camera busy");
      },
    });
    media.start();
    await vi.waitFor(() => expect(media.getSnapshot().status).toBe("closed"));
    expect((media.getSnapshot().error as Error).message).toBe("camera busy");
  });

  it("ignores a provider that reports after the call moved on", async () => {
    const fake = fakeProvider();
    const media = createRealtimeCallMedia(fake.provider);
    media.start();
    const stale = fake.handlers();
    media.stop();
    stale.onStatus("live");
    stale.onRemoteStream({ id: "late" });
    expect(media.getSnapshot()).toEqual({
      status: "closed",
      remoteStream: null,
      localStream: null,
      error: null,
    });
  });

  it("notifies subscribers and stops once", () => {
    const fake = fakeProvider();
    const media = createRealtimeCallMedia(fake.provider);
    const watcher = vi.fn();
    media.subscribe(watcher);
    media.start();
    media.stop();
    media.stop();
    expect(watcher).toHaveBeenCalledTimes(2);
  });
});
