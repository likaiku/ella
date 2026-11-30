import type { RealtimeCallActivity, RealtimeCallMedia, RealtimeCallProvider } from "@ella/core";
import { createRealtimeCallMedia } from "@ella/core";

const PICTURE_WIDTH = 640;
const PICTURE_HEIGHT = 360;
const PICTURE_FPS = 15;

/** The bot's side of a call: a moving field it draws, as a real video track. */
export interface WebCallPicture {
  /** The bot's picture as a stream, or null when this browser cannot capture one. */
  readonly stream: MediaStream | null;
  start(): void;
  setActivity(activity: RealtimeCallActivity): void;
  stop(): void;
}

/**
 * Draws the bot's picture into a canvas and captures it as a stream. A bot has no camera, so
 * this field is its far end: it breathes while listening and moves with its voice while talking.
 */
export class AvatarCallPicture implements WebCallPicture {
  private readonly canvas = document.createElement("canvas");
  private readonly context = this.canvas.getContext("2d");
  private captured: MediaStream | null = null;
  private frame: number | null = null;
  private activity: RealtimeCallActivity = { phase: "listening", level: 0 };

  constructor() {
    this.canvas.width = PICTURE_WIDTH;
    this.canvas.height = PICTURE_HEIGHT;
  }

  get stream(): MediaStream | null {
    if (!this.captured && typeof this.canvas.captureStream === "function") {
      this.captured = this.canvas.captureStream(PICTURE_FPS);
    }
    return this.captured;
  }

  start(): void {
    if (this.frame !== null) return;
    const tick = () => {
      this.draw(performance.now());
      this.frame = requestAnimationFrame(tick);
    };
    tick();
  }

  setActivity(activity: RealtimeCallActivity): void {
    this.activity = activity;
  }

  stop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    for (const track of this.captured?.getTracks() ?? []) track.stop();
    this.captured = null;
  }

  private draw(now: number): void {
    const context = this.context;
    if (!context) return;
    const { width, height } = this.canvas;
    const speaking = this.activity.phase === "speaking";
    const thinking = this.activity.phase === "thinking";
    const seconds = now / 1000;

    context.fillStyle = "#101013";
    context.fillRect(0, 0, width, height);

    const glow = context.createRadialGradient(
      width / 2,
      height / 2,
      0,
      width / 2,
      height / 2,
      width * 0.62,
    );
    const strength = speaking ? 0.34 + Math.sin(seconds * 5.2) * 0.08 : thinking ? 0.2 : 0.15;
    glow.addColorStop(0, `rgba(236, 238, 245, ${strength})`);
    glow.addColorStop(1, "rgba(16, 16, 19, 0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    const rings = speaking ? 4 : thinking ? 3 : 2;
    context.lineWidth = 1.5;
    for (let ring = 0; ring < rings; ring += 1) {
      const pace = speaking ? 0.32 : thinking ? 0.18 : 0.1;
      const phase = (seconds * pace + ring / rings) % 1;
      const radius = width * (0.12 + phase * 0.3);
      context.beginPath();
      context.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
      context.strokeStyle = `rgba(236, 238, 245, ${(1 - phase) * (speaking ? 0.5 : 0.24)})`;
      context.stroke();
    }
  }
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
  return typeof document === "undefined" ? null : new AvatarCallPicture();
}
