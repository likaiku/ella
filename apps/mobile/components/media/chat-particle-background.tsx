import { chatParticleColors, chatParticleSegment } from "@ella/chat-ui/chat-particles";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import Animated, {
  useAnimatedProps,
  useFrameCallback,
  useSharedValue,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

const AnimatedPath = Animated.createAnimatedComponent(Path);

export default function ChatParticleBackground() {
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const elapsed = useSharedValue(0);
  useFrameCallback(({ timeSinceFirstFrame }) => {
    "worklet";
    if (timeSinceFirstFrame - elapsed.value >= 33) elapsed.value = timeSinceFirstFrame;
  });

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.particles]}
      onLayout={({ nativeEvent }) => setBounds(nativeEvent.layout)}
    >
      {bounds.width > 0 && bounds.height > 0 ? (
        <Svg width="100%" height="100%">
          {chatParticleColors.map((color, band) => (
            <ParticleBand key={color} color={color} band={band} bounds={bounds} elapsed={elapsed} />
          ))}
        </Svg>
      ) : null}
    </View>
  );
}

function ParticleBand({
  color,
  band,
  bounds,
  elapsed,
}: {
  color: string;
  band: number;
  bounds: { width: number; height: number };
  elapsed: SharedValue<number>;
}) {
  const count = Math.max(90, Math.min(176, Math.round((bounds.width * bounds.height) / 3200)));
  const bands = chatParticleColors.length;
  const props = useAnimatedProps(() => {
    let path = "";
    for (let index = band; index < count; index += bands) {
      const { x, y, endX, endY } = chatParticleSegment(index, bounds, elapsed.value / 1000);
      path += `M${x.toFixed(1)} ${y.toFixed(1)}L${endX.toFixed(1)} ${endY.toFixed(1)}`;
    }
    return { d: path };
  });
  return (
    <AnimatedPath
      animatedProps={props}
      fill="none"
      stroke={color}
      strokeWidth={1.35}
      strokeLinecap="round"
    />
  );
}

const styles = StyleSheet.create({
  particles: { opacity: 0.76 },
});
