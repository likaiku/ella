import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import type { ReactNode } from "react";
import { useState } from "react";
import { StyleSheet } from "react-native";

export default function ChatBackgroundVideo({
  uri,
  fallback,
}: {
  uri: string;
  fallback: ReactNode;
}) {
  const player = useVideoPlayer(uri, (video) => {
    video.muted = true;
    video.loop = true;
    video.audioMixingMode = "mixWithOthers";
    video.play();
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const [firstFrame, setFirstFrame] = useState(false);
  if (status === "error") return fallback;

  return (
    <>
      {firstFrame ? null : fallback}
      <VideoView
        player={player}
        nativeControls={false}
        contentFit="cover"
        surfaceType="textureView"
        onFirstFrameRender={() => setFirstFrame(true)}
        style={[StyleSheet.absoluteFill, styles.video, !firstFrame && styles.pending]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  video: { opacity: 0.25 },
  pending: { opacity: 0 },
});
