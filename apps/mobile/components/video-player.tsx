import { useLingui } from "@lingui/react/macro";
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { native } from "../lib/native";

/** A local video file played with the system's controls, full screen included. */
export default function VideoPlayer({ uri, name }: { uri: string; name: string }) {
  const { t } = useLingui();
  const player = useVideoPlayer(uri);
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const [hasFrame, setHasFrame] = useState(false);
  if (status === "error") {
    return (
      <View style={styles.centered}>
        <Text accessibilityRole="alert" style={styles.error}>
          {t`Could not play that clip.`}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.fill}>
      <VideoView
        accessibilityLabel={name}
        player={player}
        nativeControls
        contentFit="contain"
        onFirstFrameRender={() => setHasFrame(true)}
        style={styles.fill}
      />
      {!hasFrame ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centered]}>
          <ActivityIndicator color={native.secondaryLabel} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { color: native.secondaryLabel, fontSize: 14, textAlign: "center" },
});
