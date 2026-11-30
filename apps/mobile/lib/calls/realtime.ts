import type { RealtimeCallProvider } from "@ella/core";
import { createRealtimeCallMedia } from "@ella/core";

/**
 * The native side of a video call. The caller's picture is a native camera preview and the
 * bot's picture is its avatar, so the session carries no stream of its own; it reports when
 * the far end is live so the call screen can animate it.
 */
const avatarProvider: RealtimeCallProvider<null> = {
  descriptor: { id: "avatar-picture", remote: "avatar", localVideo: true },
  async connect(handlers) {
    handlers.onStatus("live");
    return {
      setLocalStream() {},
      setActivity() {},
      close() {},
    };
  },
};

export function createMobileCallMedia() {
  return createRealtimeCallMedia(avatarProvider);
}
