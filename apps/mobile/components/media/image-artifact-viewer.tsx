import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import {
  imageArtifactPreview,
  imageArtifactUri,
  shareLocalFile,
} from "../../lib/artifacts/artifact-open";
import { imageDismissBackdropOpacity, shouldDismissImage } from "../../lib/messages/image-dismiss";
import type { ImageSize } from "../../lib/messages/inline-image";
import { fitImageSize } from "../../lib/messages/inline-image";
import { iosAtLeast } from "../../lib/native/native-controls";
import { NativeSymbol } from "../native/native-symbol";
import { EllaIconButton } from "../ui/beui/ella-button";
import { EllaLoader } from "../ui/beui/ella-loader";
import type { MotionValue } from "../ui/beui/ella-motion";
import {
  animateMotion,
  BEUIAnimated,
  useMotionStyle,
  useMotionValue,
} from "../ui/beui/ella-motion";

export type ImageArtifactPreviewTarget = {
  artifactId: string;
  name: string;
  mimeType: string;
};

const HEADER_HEIGHT = 54;
const MIN_SCALE = 1;
const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;

/**
 * The image at its contained size inside `box`. Pinch to zoom, drag to pan while zoomed with the
 * pan clamped to what is actually displayed, double-tap to toggle, drag or single tap at 1x to close.
 */
function ZoomableImage({
  uri,
  displayed,
  box,
  onClose,
  onError,
  dismissY,
}: {
  uri: string;
  displayed: ImageSize;
  box: ImageSize;
  onClose: () => void;
  onError: () => void;
  dismissY: MotionValue<number>;
}) {
  const scale = useMotionValue<number>(1);
  const savedScale = useMotionValue<number>(1);
  const translateX = useMotionValue<number>(0);
  const translateY = useMotionValue<number>(0);
  const savedX = useMotionValue<number>(0);
  const savedY = useMotionValue<number>(0);

  const dismissible = useMotionValue<boolean>(false);
  const closing = useMotionValue<boolean>(false);
  const startX = useMotionValue<number>(0);
  const startY = useMotionValue<number>(0);

  const restoreBackdrop = () => {
    "worklet";
    dismissY.value = animateMotion(dismissY, 0, "spring");
  };
  const resetToRest = () => {
    "worklet";
    scale.value = animateMotion(scale, 1);
    savedScale.value = 1;
    translateX.value = animateMotion(translateX, 0);
    translateY.value = animateMotion(translateY, 0);
    savedX.value = 0;
    savedY.value = 0;
    restoreBackdrop();
  };
  const close = () => {
    "worklet";
    if (closing.value) return;
    closing.value = true;
    scheduleOnRN(onClose);
  };
  const clampPan = (x: number, y: number) => {
    "worklet";
    const maxX = Math.max(0, (displayed.width * scale.value - box.width) / 2);
    const maxY = Math.max(0, (displayed.height * scale.value - box.height) / 2);
    translateX.value = Math.min(maxX, Math.max(-maxX, x));
    translateY.value = Math.min(maxY, Math.max(-maxY, y));
  };

  // A rotation changes the box and the displayed size; a pan that fit before may now sit
  // outside the viewport, so start again from 1x.
  useEffect(() => {
    dismissible.value = false;
    resetToRest();
  }, [box.width, box.height]);

  const pinch = Gesture.Pinch()
    .onStart(() => {
      dismissible.value = false;
      dismissY.value = 0;
    })
    .onUpdate((event) => {
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, savedScale.value * event.scale));
      scale.value = next;
      // Keep the current pan inside the bounds of the new scale, so shrinking never strands
      // the image off-screen.
      clampPan(translateX.value, translateY.value);
    })
    .onEnd(() => {
      if (scale.value <= 1.02) {
        resetToRest();
        return;
      }
      savedScale.value = scale.value;
      savedX.value = translateX.value;
      savedY.value = translateY.value;
    });
  const pan = Gesture.Pan()
    .maxPointers(2)
    .manualActivation(true)
    .onTouchesDown((event, manager) => {
      if (event.numberOfTouches === 1) {
        const touch = event.allTouches[0];
        if (!touch) return;
        startX.value = touch.absoluteX;
        startY.value = touch.absoluteY;
        dismissible.value = savedScale.value === 1 && scale.value <= 1;
        // Leave the native back gesture's edge free, even for diagonal drags.
        if (touch.absoluteX < 24) manager.fail();
      } else {
        dismissible.value = false;
        dismissY.value = 0;
      }
    })
    .onTouchesMove((event, manager) => {
      const touch = event.allTouches[0];
      if (!touch) return;
      const dx = Math.abs(touch.absoluteX - startX.value);
      const dy = Math.abs(touch.absoluteY - startY.value);
      if (savedScale.value > 1) {
        if (Math.max(dx, dy) > 10) manager.activate();
      } else if (dismissible.value) {
        if (dx > 16 && dx > dy) manager.fail();
        else if (dy > 10 && dy > dx) manager.activate();
      }
    })
    .onUpdate((event) => {
      if (dismissible.value && savedScale.value === 1 && scale.value <= 1) {
        dismissY.value = event.translationY;
      } else if (savedScale.value > 1) {
        clampPan(savedX.value + event.translationX, savedY.value + event.translationY);
      }
    })
    .onEnd((event, success) => {
      if (
        success &&
        dismissible.value &&
        savedScale.value === 1 &&
        scale.value <= 1 &&
        shouldDismissImage(event.translationY, event.velocityY)
      ) {
        close();
      }
      savedX.value = translateX.value;
      savedY.value = translateY.value;
    })
    .onFinalize(() => {
      dismissible.value = false;
      if (!closing.value) restoreBackdrop();
    });
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((_event, success) => {
      if (!success) return;
      const next = savedScale.value > 1 ? 1 : DOUBLE_TAP_SCALE;
      resetToRest();
      scale.value = animateMotion(scale, next);
      savedScale.value = next;
    });
  const singleTap = Gesture.Tap()
    .numberOfTaps(1)
    .onEnd((_event, success) => {
      if (success && savedScale.value <= 1) close();
    });
  const gesture = Gesture.Race(
    Gesture.Exclusive(doubleTap, singleTap),
    Gesture.Simultaneous(pinch, pan),
  );
  const animatedStyle = useMotionStyle(() => {
    "worklet";
    return {
      transform: [
        { translateX: translateX.value },
        { translateY: translateY.value + dismissY.value },
        { scale: scale.value },
      ],
    };
  });

  return (
    <GestureDetector gesture={gesture}>
      <BEUIAnimated.Image
        source={{ uri }}
        resizeMode="contain"
        style={[{ width: displayed.width, height: displayed.height }, animatedStyle]}
        onError={onError}
        accessibilityIgnoresInvertColors
      />
    </GestureDetector>
  );
}

/**
 * Full-screen image viewer: zoom, share or export through the system sheet, close. Rendered as
 * a transparent stack screen (see app/image.tsx) so dragging reveals the thread underneath.
 * A React Native Modal instead leaves the viewer black on iOS after cancelling the share sheet.
 */
export function ImageArtifactViewer({
  threadTarget,
  target,
  onClose,
}: {
  threadTarget: MobileArtifactTarget;
  target: ImageArtifactPreviewTarget;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  const insets = useSafeAreaInsets();
  const dismissY = useMotionValue(0);
  const backdropStyle = useMotionStyle(() => {
    "worklet";
    return {
      backgroundColor: tokens.background,
      opacity: imageDismissBackdropOpacity(dismissY.value),
    };
  });
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const [box, setBox] = useState<ImageSize | null>(null);
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; uri: string; natural: ImageSize }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const targetBotId = "botId" in threadTarget ? threadTarget.botId : undefined;
  const targetGroupId = "groupId" in threadTarget ? threadTarget.groupId : undefined;
  const requestTarget = (): MobileArtifactTarget =>
    targetBotId !== undefined ? { botId: targetBotId } : { groupId: targetGroupId! };
  const fail = (error: unknown) =>
    setState({
      status: "error",
      message: errorText(error, t`Could not load image`),
    });

  useEffect(() => {
    let cancelled = false;
    void imageArtifactPreview(requestTarget(), target.artifactId, target.mimeType)
      .then(({ uri, size }) => {
        if (!cancelled) setState({ status: "ready", uri, natural: size });
      })
      .catch((error) => {
        if (!cancelled) fail(error);
      });
    return () => {
      cancelled = true;
    };
    // The request target is derived from the two ids below.
  }, [targetBotId, targetGroupId, target.artifactId, target.mimeType]);

  // Re-resolve the file before sharing: it re-downloads when the OS purged the cache since load.
  const share = () =>
    void imageArtifactUri(requestTarget(), target.artifactId, target.mimeType)
      .then((uri) => shareLocalFile(uri, target.mimeType, target.name))
      .catch((error) => Alert.alert(t`Could not share image`, errorText(error, t`Try again.`)));

  return (
    // Insets come from the SafeAreaProvider mounted by app/image.tsx, seeded with the window
    // metrics so they are right on the first frame.
    <BEUIAnimated.View
      style={[
        styles.screen,
        backdropStyle,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          {
            borderBottomColor: tokens.border,
            borderBottomWidth: iosAtLeast(26) ? 0 : StyleSheet.hairlineWidth,
          },
        ]}
      >
        <EllaIconButton
          accessibilityLabel={t`Close image`}
          icon={<NativeSymbol ios="xmark" android="close" color={tokens.foreground} />}
          onPress={close}
        />
        <EllaIconButton
          accessibilityLabel={t`Share ${ph({ name: target.name })}`}
          icon={
            <NativeSymbol
              ios="square.and.arrow.up"
              android="share-social-outline"
              color={tokens.foreground}
            />
          }
          onPress={share}
        />
      </View>
      <View
        style={styles.stage}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          if (width <= 0 || height <= 0) return;
          setBox((current) =>
            current?.width === width && current?.height === height ? current : { width, height },
          );
        }}
      >
        {state.status === "ready" && box ? (
          <ZoomableImage
            uri={state.uri}
            displayed={fitImageSize(state.natural, box.width, box.height)}
            box={box}
            onClose={close}
            dismissY={dismissY}
            onError={() => fail(new Error(t`Could not load image`))}
          />
        ) : state.status === "error" ? (
          <Text style={[styles.message, { color: tokens.mutedForeground }]}>{state.message}</Text>
        ) : (
          <EllaLoader
            size="large"
            color={tokens.mutedForeground}
            accessibilityLabel={t`Loading image…`}
          />
        )}
      </View>
    </BEUIAnimated.View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    height: HEADER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
  },
  stage: { flex: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  message: { fontSize: 15, textAlign: "center", padding: 24 },
});
