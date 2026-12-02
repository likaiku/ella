import type { RealtimeCallActivity } from "@ella/core";

const PICTURE_WIDTH = 640;
const PICTURE_HEIGHT = 360;
const PICTURE_FPS = 15;

/** The bot's animated call picture, rendered behind the shared BEUI motion boundary. */
export class BeuiAvatarCallPicture {
  private readonly canvas = document.createElement("canvas");
  private readonly context = this.canvas.getContext("2d");
  private readonly motionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  private captured: MediaStream | null = null;
  private frame: number | null = null;
  private running = false;
  private listening = false;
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
    if (this.running) return;
    this.running = true;
    this.draw(performance.now());
    if (this.motionQuery?.matches) return;
    this.motionQuery?.addEventListener("change", this.handleMotionChange);
    this.listening = true;
    this.schedule();
  }

  setActivity(activity: RealtimeCallActivity): void {
    this.activity = activity;
    if (this.running && this.frame === null) this.draw(performance.now());
  }

  stop(): void {
    this.running = false;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    if (this.listening) {
      this.motionQuery?.removeEventListener("change", this.handleMotionChange);
      this.listening = false;
    }
    for (const track of this.captured?.getTracks() ?? []) track.stop();
    this.captured = null;
  }

  private readonly handleMotionChange = () => {
    if (!this.running) return;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.draw(performance.now());
    if (this.motionQuery?.matches) {
      this.motionQuery.removeEventListener("change", this.handleMotionChange);
      this.listening = false;
    } else {
      this.motionQuery?.addEventListener("change", this.handleMotionChange);
      this.listening = true;
      this.schedule();
    }
  };

  private schedule(): void {
    if (!this.running || this.frame !== null || this.motionQuery?.matches) return;
    const tick = (now: number) => {
      this.frame = null;
      if (!this.running) return;
      this.draw(now);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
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
