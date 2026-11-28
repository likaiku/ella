import defaultBackground from "@ella/chat-ui/default-chat-background.png";
import { useIsFocused } from "expo-router";
import { lazy, Suspense, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { useResolvedAppearance } from "../../lib/native/native";
import { useAppForeground } from "../../lib/platform/app-foreground";
import { chatBackground, chatBackgroundScope } from "../../lib/preferences/chat-background";
import { useReducedMotionPreference } from "../ui/beui/hooks/use-reduced-motion";

const BackgroundVideo = lazy(() => import("./chat-background-video"));
const ChatParticleBackground = lazy(() => import("./chat-particle-background"));

export function ChatBackground({ userId }: { userId: string | undefined }) {
  const { background, loading } = chatBackground.useBackground(chatBackgroundScope(userId));
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const reduceMotion = useReducedMotionPreference();
  const fallback = <DefaultBackground />;
  let layer = fallback;
  if (!loading) {
    if (background?.kind === "image") {
      layer = <BackgroundImage key={background.uri} uri={background.uri} />;
    } else if (focused && foreground && !reduceMotion) {
      layer = (
        <Suspense fallback={fallback}>
          {background ? (
            <BackgroundVideo key={background.uri} uri={background.uri} fallback={fallback} />
          ) : (
            <ChatParticleBackground />
          )}
        </Suspense>
      );
    }
  }
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      {layer}
    </View>
  );
}

function DefaultBackground() {
  const opacity = useResolvedAppearance() === "dark" ? styles.defaultDark : styles.defaultLight;
  return (
    <Image
      source={defaultBackground}
      resizeMode="stretch"
      style={[StyleSheet.absoluteFill, opacity]}
    />
  );
}

function BackgroundImage({ uri }: { uri: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <DefaultBackground />;
  return (
    <Image
      source={{ uri }}
      resizeMode="cover"
      style={styles.custom}
      onError={() => setFailed(true)}
    />
  );
}

const styles = StyleSheet.create({
  custom: { ...StyleSheet.absoluteFill, opacity: 0.25 },
  defaultLight: { opacity: 0.8 },
  defaultDark: { opacity: 0.15 },
});
