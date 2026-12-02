import type { RealtimeCallActivity, RealtimeCallMedia, RealtimeCallProvider } from "@ella/core";
import { createRealtimeCallMedia } from "@ella/core";
import { BeuiAvatarCallPicture } from "@ella/ui-web/beui/avatar-call-picture";

/** The bot's side of a call: a moving field it draws, as a real video track. */
export interface WebCallPicture {
  /** The bot's picture as a stream, or null when this browser cannot capture one. */
  readonly stream: MediaStream | null;
  start(): void;
  setActivity(activity: RealtimeCallActivity): void;
  stop(): void;
}

const NO_PICTURE: RealtimeCallProvider<MediaStream> = {
  descriptor: { id: "avatar-picture", remote: "avatar", localVideo: true },
  async connect() {
    throw new Error("Live video is not supported here.");
  },
};

function pictureProvider(
  createPicture: () => WebCallPicture | null,
): RealtimeCallProvider<MediaStream> {
  return {
    descriptor: { id: "avatar-picture", remote: "avatar", localVideo: true },
    async connect(handlers) {
      const picture = createPicture();
      if (!picture) throw new Error("Live video is not supported here.");
      const stream = picture.stream;
      if (!stream) throw new Error("Live video is not supported here.");
      picture.start();
      handlers.onRemoteStream(stream);
      handlers.onStatus("live");
      return {
        // The caller's camera stays on this screen: the bot's far end has no one to send it to.
        setLocalStream() {},
        setActivity: (activity) => picture.setActivity(activity),
        close: () => picture.stop(),
      };
    },
  };
}

/**
 * The built-in live picture of a bot call. It runs entirely on the caller's device, like the
 * rest of the product: a real media service would replace this provider, not the call.
 */
export function createWebCallMedia(
  createPicture: (() => WebCallPicture | null) | null = defaultPicture,
): RealtimeCallMedia<MediaStream> {
  return createRealtimeCallMedia(createPicture ? pictureProvider(createPicture) : NO_PICTURE);
}

function defaultPicture(): WebCallPicture | null {
  return typeof document === "undefined" ? null : new BeuiAvatarCallPicture();
}
