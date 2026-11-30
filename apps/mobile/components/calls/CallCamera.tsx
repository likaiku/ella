import { CameraView } from "expo-camera";
import { useEffect, useRef } from "react";
import { StyleSheet } from "react-native";
import { registerCallCamera } from "../../lib/calls/camera";

/** The caller's live preview during a video call; frames for the bot come from this view. */
export function CallCamera() {
  const camera = useRef<CameraView>(null);
  useEffect(() => {
    registerCallCamera(camera.current);
    return () => registerCallCamera(null);
  }, []);
  return <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="front" mirror />;
}
