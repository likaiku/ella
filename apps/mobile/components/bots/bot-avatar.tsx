import type { BotAvatarSet } from "@ella/contracts";
import type { AvatarEyes, AvatarMotionMode, LogoAvatarActivity } from "@ella/core";
import {
  AVATAR_LID_CLOSE,
  AVATAR_MOTION_UNITS,
  AVATAR_TYPING_DOTS,
  avatarClip,
  avatarClock,
  avatarFrame,
  avatarLifeState,
  avatarPokeFrame,
  avatarRestingBlink,
  avatarSchedulePose,
  avatarThinkingDot,
  avatarWorkingDot,
  botEyeInk,
  fixedBotLook,
  isRunWorking,
  SHIPPED_BOT_AVATAR_EYES,
  SHIPPED_BOT_AVATAR_VIEWBOX,
  shippedBotAvatarShapePath,
} from "@ella/core";
import { useLingui } from "@lingui/react/macro";
import { memo } from "react";
import { View } from "react-native";
import Svg, { G, Path, Rect } from "react-native-svg";
import type { AvatarLife } from "../../lib/bots/avatar-life";
import { useAvatarOnScreen, useLife, usePoke, useSettling } from "../../lib/bots/avatar-life";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { EllaCard } from "../ui/beui/ella-card";
import {
  BEUIAnimated,
  MotionView,
  useMotionStyle,
  useMotionSvgProps,
  useBEUIReducedMotion as useReducedMotion,
} from "../ui/beui/ella-motion";

const AnimatedRect = BEUIAnimated.createAnimatedComponent(Rect);

/** How far (0–1) the face has turned into the typing dots, for a morph of 0–1. */
function morphGrow(morph: number): number {
  "worklet";
  const t = Math.min(Math.max(morph, 0), 1);
  return t * t * (3 - 2 * t);
}
/** The face shrinks until it is the size of the middle typing dot. */
const MORPH_SHRINK = 1 - (2 * AVATAR_TYPING_DOTS.radius) / AVATAR_MOTION_UNITS;
/** How many units wide a view box is. */
function viewBoxUnits(viewBox: string): number {
  return Number(viewBox.split(" ")[2]);
}

/** The avatar's flat frame right now, a tap poke included; a worklet. */
function liveFrame(life: AvatarLife) {
  "worklet";
  const now = life.seconds.value;
  const segments = life.schedule.value;
  const pose = avatarSchedulePose(segments, now);
  const frame = avatarFrame(pose, life.awake.value);
  if (life.awake.value < 1) {
    // Resting and Reduce Motion blinks: the authored blink times, with the resting blink.
    let shut = 0;
    for (const segment of segments) {
      if (!segment.clip || segment.start > now) continue;
      const clip = avatarClip(segment.clip);
      for (const blink of clip.blinks ?? [])
        shut = Math.max(shut, avatarRestingBlink(now - segment.start - blink));
    }
    frame.lid = Math.min(frame.lid, 1 - AVATAR_LID_CLOSE * shut);
  }
  const poke = life.poke.value;
  if (poke) {
    const extra = avatarPokeFrame(poke, life.pokeProgress.value);
    frame.rotate += extra.rotate;
    frame.translateY += extra.translateY;
    frame.scaleY *= extra.scaleY;
    frame.eyeY += extra.eyeY;
  }
  // The face shrinks into the middle typing dot while the bot writes.
  const grow = morphGrow(life.morph.value);
  frame.scaleX *= 1 - MORPH_SHRINK * grow;
  frame.scaleY *= 1 - MORPH_SHRINK * grow;
  return { frame, grow };
}

/** The body transform for an avatar `size` points wide. */
function useBodyStyle(life: AvatarLife, size: number) {
  return useMotionStyle(() => {
    "worklet";
    const { frame, grow } = liveFrame(life);
    return {
      opacity: 1 - grow,
      transform: [
        { translateX: frame.translateX * size },
        { translateY: frame.translateY * size },
        { rotate: `${frame.rotate}deg` },
        { scaleX: frame.scaleX },
        { scaleY: frame.scaleY },
      ],
    };
  });
}

/** An eye's offset (motion units), its height and whether it shows. */
function eyeState(life: AvatarLife) {
  "worklet";
  const { frame, grow } = liveFrame(life);
  return { x: frame.eyeX, y: frame.eyeY, lid: frame.lid, hidden: grow >= 0.5 };
}

export interface BotAvatarProps {
  color: string;
  size?: number;
  status?: string;
  identity?: string;
  avatarSet?: BotAvatarSet;
  activity?: LogoAvatarActivity;
  muted?: boolean;
  motion?: AvatarMotionMode;
  composing?: boolean;
  pokeable?: boolean;
}

function WorkingDot({ size, muted }: { size: number; muted: boolean }) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const dot = avatarWorkingDot(size);
  return (
    <View
      accessibilityLabel={t`Working`}
      style={{
        position: "absolute",
        right: muted ? undefined : dot.inset - dot.ring,
        left: muted ? dot.inset - dot.ring : undefined,
        bottom: dot.inset - dot.ring,
        width: dot.diameter + dot.ring * 2,
        height: dot.diameter + dot.ring * 2,
        borderRadius: size,
        borderWidth: dot.ring,
        borderColor: tokens.background,
        backgroundColor: tokens.workingDot,
      }}
    />
  );
}

function MutedBadge({ size }: { size: number }) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  return (
    <View
      accessible
      accessibilityLabel={t`Notifications silenced`}
      style={{
        position: "absolute",
        right: -2,
        bottom: -2,
        width: Math.max(14, Math.round(size * 0.34)),
        height: Math.max(14, Math.round(size * 0.34)),
        borderRadius: size,
        borderWidth: 2,
        borderColor: tokens.background,
        // Opaque under the translucent fill, so the avatar does not show through the bell.
        backgroundColor: tokens.background,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          borderRadius: size,
          backgroundColor: tokens.secondary,
        }}
      />
      <NativeSymbol
        ios="bell.slash.fill"
        android="notifications-off"
        size={Math.max(8, Math.round(size * 0.17))}
        color={tokens.foreground}
      />
    </View>
  );
}

export const BotAvatar = memo(function BotAvatar({
  color,
  size = 54,
  status,
  identity,
  muted = false,
  motion = "lazy",
  composing = false,
  pokeable = false,
}: BotAvatarProps) {
  const tokens = useMobileTokens();
  const state = avatarLifeState(status, composing);
  // The working dot marks a bot at work, not one writing its reply; a running avatar is
  // itself that sign, so it carries none.
  const isWorking = isRunWorking(status) && !composing && motion !== "running";
  const { color: fillColor, shapeIndex } = fixedBotLook(color, identity);
  const eyeColor = botEyeInk(fillColor, tokens);
  const onScreen = useAvatarOnScreen();
  const reducedMotion = useReducedMotion();
  const settling = useSettling(state);
  const clock = avatarClock({
    mode: motion,
    onScreen,
    hasEyes: true,
    size,
    state,
    settling,
    reducedMotion,
  });
  const life = useLife(state, clock, size, motion);
  const poke = usePoke(life, pokeable && clock === "running");
  const bodyStyle = useBodyStyle(life, size);
  const avatar = (
    <View style={{ width: size, height: size }}>
      <ShippedShapeAvatar
        color={fillColor}
        eyeColor={eyeColor}
        shapePath={shippedBotAvatarShapePath(shapeIndex)}
        size={size}
        life={life}
        bodyStyle={bodyStyle}
      />
      {clock !== "still" ? <ThinkingDots color={fillColor} size={size} life={life} /> : null}
      {isWorking ? <WorkingDot size={size} muted={muted} /> : null}
      {muted ? <MutedBadge size={size} /> : null}
    </View>
  );
  // A tap is a little toy, not an action, so it stays out of the accessibility tree.
  return pokeable ? (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <EllaCard
        tone="plain"
        accessibilityRole="none"
        disableAnimation
        onPress={poke}
        style={{ width: size, height: size, padding: 0, borderWidth: 0 }}
      >
        {avatar}
      </EllaCard>
    </View>
  ) : (
    avatar
  );
});

/** The three typing dots a writing bot's avatar turns into; the middle one is its body. */
function ThinkingDots({ color, size, life }: { color: string; size: number; life: AvatarLife }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", width: size, height: size }}>
      <Dot slot={0} color={color} size={size} life={life} />
      <Dot slot={1} color={color} size={size} life={life} />
      <Dot slot={2} color={color} size={size} life={life} />
    </View>
  );
}

function Dot({
  slot,
  color,
  size,
  life,
}: {
  slot: 0 | 1 | 2;
  color: string;
  size: number;
  life: AvatarLife;
}) {
  const style = useMotionStyle(() => {
    "worklet";
    const dot = avatarThinkingDot(slot, life.seconds.value, life.morph.value);
    const unit = size / AVATAR_MOTION_UNITS;
    const radius = dot.radius * unit;
    return {
      opacity: dot.opacity,
      width: radius * 2,
      height: radius * 2,
      borderRadius: radius,
      left: size / 2 + dot.x * unit - radius,
      top: size / 2 + dot.y * unit - radius,
    };
  });
  return <MotionView sample={style} style={[{ position: "absolute", backgroundColor: color }]} />;
}

type BodyStyle = ReturnType<typeof useMotionStyle>;

/** Bar eyes' live props: motion offsets scaled to the view box, closing about their centre. */
function useBarEyes(eyes: AvatarEyes, viewBox: string, life: AvatarLife) {
  const scale = viewBoxUnits(viewBox) / AVATAR_MOTION_UNITS;
  const eyeProps = (cx: number) => () => {
    "worklet";
    const state = eyeState(life);
    const height = state.hidden ? 0 : eyes.height * state.lid;
    return {
      x: cx - eyes.width / 2 + state.x * scale,
      y: eyes.cy - height / 2 + state.y * scale,
      height,
    };
  };
  return [useMotionSvgProps(eyeProps(eyes.leftCx)), useMotionSvgProps(eyeProps(eyes.rightCx))];
}

function ShippedShapeAvatar({
  color,
  eyeColor,
  shapePath,
  size,
  life,
  bodyStyle,
}: {
  color: string;
  eyeColor: string;
  shapePath: string;
  size: number;
  life: AvatarLife;
  bodyStyle: BodyStyle;
}) {
  const eyes = SHIPPED_BOT_AVATAR_EYES;
  const [leftEye, rightEye] = useBarEyes(eyes, SHIPPED_BOT_AVATAR_VIEWBOX, life);
  return (
    <MotionView sample={bodyStyle} style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={SHIPPED_BOT_AVATAR_VIEWBOX}>
        <Path d={shapePath} fill={color} />
        <G fill={eyeColor}>
          <AnimatedRect animatedProps={leftEye} width={eyes.width} rx={eyes.width / 2} />
          <AnimatedRect animatedProps={rightEye} width={eyes.width} rx={eyes.width / 2} />
        </G>
      </Svg>
    </MotionView>
  );
}
