/**
 * A video call shows the caller's camera and the bot's own picture, and gives the bot still
 * frames from the camera: one picture per spoken turn, sent with that turn like an attachment.
 * The live pictures travel through the call's media session (`calls/realtime.ts`).
 */

/** Longest edge of a frame sent to the bot; a turn needs a usable picture, not a photo. */
export const CALL_FRAME_MAX_EDGE = 768;
/** JPEG quality of a frame sent to the bot. */
export const CALL_FRAME_QUALITY = 0.6;
/** One artifact name, so a call's frames never read as separate files. */
export const CALL_FRAME_NAME = "camera-frame.jpg";

/**
 * The camera is video-only: the microphone belongs to dictation, and asking for it here would
 * open a second capture of the same device.
 */
export const CALL_CAMERA_CONSTRAINTS = {
  video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: false,
} as const;

/** Fit a camera frame inside `maxEdge`, keeping its shape and at least one pixel. */
export function callFrameSize(
  width: number,
  height: number,
  maxEdge = CALL_FRAME_MAX_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export const CALL_FRAME_CLIENT_NONCE_PREFIX = "call-frame:";

/**
 * Artifact upload nonce for one frame of one call. Repeating the same turn's upload returns the
 * artifact already created instead of a second copy.
 */
export function callFrameNonce(callId: string, turn: number): string {
  if (callId.includes(":")) throw new Error(`callId must not contain ":": ${callId}`);
  return `${CALL_FRAME_CLIENT_NONCE_PREFIX}${callId}:${turn}`;
}
