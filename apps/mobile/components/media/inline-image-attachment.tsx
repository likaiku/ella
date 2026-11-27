import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import type { PressableProps } from "react-native";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { imageArtifactPreview } from "../../lib/artifacts/artifact-open";
import type { ImageSize } from "../../lib/messages/inline-image";
import { fitImageSize } from "../../lib/messages/inline-image";
import { ButtonRoot } from "../ui/beui/components/button/button";
import { EllaLoader } from "../ui/beui/ella-loader";

const MAX_INLINE_HEIGHT = 360;

/**
 * An image attachment rendered inside a chat bubble. The artifact is fetched through the
 * authenticated RPC (the server does not serve artifacts to a bare URL), cached on disk and
 * shown at its natural size, scaled down to fit the bubble. Tapping it opens the viewer.
 */
export function InlineImageAttachment({
  threadTarget,
  artifactId,
  name,
  mimeType,
  onOpen,
  pressableProps,
  labelColor,
}: {
  threadTarget: MobileArtifactTarget;
  artifactId: string;
  name: string;
  mimeType: string;
  onOpen: () => void;
  pressableProps?: Omit<PressableProps, "onPress" | "children" | "style">;
  labelColor: string;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  const { width: windowWidth } = useWindowDimensions();
  const maxWidth = Math.min(Math.round(windowWidth * 0.68), 400);
  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; uri: string; size: ImageSize } | { status: "error" }
  >({ status: "loading" });
  const targetBotId = "botId" in threadTarget ? threadTarget.botId : undefined;
  const targetGroupId = "groupId" in threadTarget ? threadTarget.groupId : undefined;

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    const target: MobileArtifactTarget =
      targetBotId !== undefined ? { botId: targetBotId } : { groupId: targetGroupId! };
    imageArtifactPreview(target, artifactId, mimeType)
      .then((loaded) => {
        if (!cancelled) setState({ status: "ready", ...loaded });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [targetBotId, targetGroupId, artifactId, mimeType]);

  const canOpen = state.status !== "loading";
  const openLabel = canOpen ? t`Open image ${name}` : undefined;

  if (state.status === "ready") {
    const size = fitImageSize(state.size, maxWidth, MAX_INLINE_HEIGHT);
    return (
      <ButtonRoot
        {...pressableProps}
        accessibilityRole="imagebutton"
        accessibilityLabel={openLabel}
        onPress={onOpen}
      >
        <Image
          source={{ uri: state.uri }}
          style={[styles.image, size, { backgroundColor: tokens.muted }]}
          accessibilityIgnoresInvertColors
        />
      </ButtonRoot>
    );
  }
  // A loading preview stays non-actional rather than becoming a BEUI button that does nothing.
  const content = (
    <View style={[styles.placeholder, { backgroundColor: tokens.muted }]}>
      <Text style={[styles.label, { color: labelColor }]}>🖼 {name}</Text>
      {state.status === "loading" ? (
        <EllaLoader
          size="small"
          color={tokens.mutedForeground}
          accessibilityLabel={t`Loading image…`}
        />
      ) : (
        <Text style={[styles.hint, { color: tokens.mutedForeground }]}>{t`Tap to open`}</Text>
      )}
    </View>
  );
  if (state.status === "error")
    return (
      <ButtonRoot
        {...pressableProps}
        accessibilityRole="button"
        accessibilityLabel={openLabel}
        onPress={onOpen}
      >
        {content}
      </ButtonRoot>
    );
  return <Pressable {...pressableProps}>{content}</Pressable>;
}

const styles = StyleSheet.create({
  image: { borderRadius: 12, overflow: "hidden" },
  placeholder: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  label: { fontSize: 15 },
  hint: { fontSize: 13, marginTop: 2 },
});
