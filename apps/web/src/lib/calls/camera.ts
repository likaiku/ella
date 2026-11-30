import { CALL_CAMERA_CONSTRAINTS, CALL_FRAME_QUALITY, callFrameSize } from "@ella/core";
import { bestEffort } from "@ella/logging/best-effort";
import { t } from "@lingui/core/macro";
import { errorText } from "../query/user-error";

export type CallCameraSnapshot = {
  stream: MediaStream | null;
  /** Why the last start failed, in words the caller can act on. */
  error: string | null;
};

const CAMERA_IDLE: CallCameraSnapshot = { stream: null, error: null };

/**
 * The call's camera: one video-only stream, shown to the caller and sampled once per turn.
 * The microphone stays with dictation, so this never opens a second audio capture.
 */
export class CallCamera {
  private snapshot: CallCameraSnapshot = CAMERA_IDLE;
  /** Played offscreen only so a frame is always ready to draw. */
  private preview: HTMLVideoElement | null = null;
  private starting: Promise<CallCameraSnapshot> | null = null;
  /** Bumped by stop, so a stream granted after the call ended is stopped instead of shown. */
  private epoch = 0;

  get state(): CallCameraSnapshot {
    return this.snapshot;
  }

  get active(): boolean {
    return this.snapshot.stream !== null;
  }

  async start(): Promise<CallCameraSnapshot> {
    if (this.snapshot.stream) return this.snapshot;
    if (this.starting) return this.starting;
    this.starting = this.open().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async open(): Promise<CallCameraSnapshot> {
    const epoch = this.epoch;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(CALL_CAMERA_CONSTRAINTS);
      if (this.epoch !== epoch) {
        for (const track of stream.getTracks()) track.stop();
        return this.snapshot;
      }
      this.attachPreview(stream);
      this.set({ stream, error: null });
    } catch (error) {
      if (this.epoch !== epoch) return this.snapshot;
      this.set({ stream: null, error: errorText(error, t`Camera failed`) });
    }
    return this.snapshot;
  }

  stop(): void {
    this.epoch += 1;
    this.starting = null;
    if (this.preview) {
      this.preview.pause();
      this.preview.srcObject = null;
      this.preview = null;
    }
    for (const track of this.snapshot.stream?.getTracks() ?? []) track.stop();
    this.set(CAMERA_IDLE);
  }

  /** One JPEG of the current frame, at the size a turn sends; null before any frame arrives. */
  snapshotFrame(): { base64: string; mimeType: "image/jpeg" } | null {
    const preview = this.preview;
    if (!preview || preview.videoWidth <= 0 || preview.videoHeight <= 0) return null;
    const size = callFrameSize(preview.videoWidth, preview.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(preview, 0, 0, size.width, size.height);
    const dataUrl = canvas.toDataURL("image/jpeg", CALL_FRAME_QUALITY);
    const marker = "data:image/jpeg;base64,";
    if (!dataUrl.startsWith(marker)) return null;
    return { base64: dataUrl.slice(marker.length), mimeType: "image/jpeg" };
  }

  private attachPreview(stream: MediaStream) {
    const preview = document.createElement("video");
    preview.muted = true;
    preview.autoplay = true;
    preview.playsInline = true;
    preview.srcObject = stream;
    this.preview = preview;
    void bestEffort("camera preview playback", preview.play());
  }

  private set(next: CallCameraSnapshot) {
    this.snapshot = next;
  }
}

export const callCamera = new CallCamera();
