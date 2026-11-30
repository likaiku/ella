import { CALL_FRAME_QUALITY, callFrameSize } from "@ella/core";
import { File } from "expo-file-system";
import type { CallClip } from "./call-session";

/** The live preview a call screen mounted; frames are taken from it between spoken turns. */
export interface CallCameraHandle {
  takePictureAsync(options: {
    quality?: number;
    skipProcessing?: boolean;
    shutterSound?: boolean;
  }): Promise<{ uri: string; width: number; height: number } | undefined>;
}

let handle: CallCameraHandle | null = null;

/** The call screen registers its preview while it is on, and clears it when it unmounts. */
export function registerCallCamera(next: CallCameraHandle | null): void {
  handle = next;
}

/** Asks for the camera before any preview mounts, so a denied permission is a caption. */
export async function requestCallCamera(): Promise<boolean> {
  const { Camera } = await import("expo-camera");
  const permission = await Camera.getCameraPermissionsAsync();
  if (permission.granted) return true;
  return (await Camera.requestCameraPermissionsAsync()).granted;
}

/**
 * One still frame of the caller's camera for the bot's turn, fitted to the call frame size.
 * Every temporary file is removed; a missing preview or a failed capture is no frame.
 */
export async function captureCallFrame(): Promise<CallClip | null> {
  const camera = handle;
  if (!camera) return null;
  const picture = await camera.takePictureAsync({
    quality: CALL_FRAME_QUALITY,
    shutterSound: false,
  });
  if (!picture?.uri) return null;
  const { width, height } = callFrameSize(picture.width, picture.height);
  try {
    const { manipulateAsync, SaveFormat } = await import("expo-image-manipulator");
    const resized = await manipulateAsync(
      picture.uri,
      [width >= height ? { resize: { width } } : { resize: { height } }],
      { compress: CALL_FRAME_QUALITY, format: SaveFormat.JPEG, base64: true },
    );
    if (!resized.base64) return null;
    deleteQuietly(resized.uri);
    return { base64: resized.base64, mimeType: "image/jpeg" };
  } finally {
    deleteQuietly(picture.uri);
  }
}

function deleteQuietly(uri: string): void {
  try {
    new File(uri).delete();
  } catch {
    // The picture is disposable; a leftover in the cache is fine.
  }
}
