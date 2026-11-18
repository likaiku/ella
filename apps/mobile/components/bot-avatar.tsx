import type { BotAvatarSet } from "@ella/contracts";
import type { AvatarEyes, AvatarMotionMode, AvatarPresence, LogoAvatarActivity } from "@ella/core";
import {
  AVATAR_FAILED_SHAKE_SECONDS,
  AVATAR_LID_CLOSE,
  AVATAR_MOTION_UNITS,
  AVATAR_TYPING_DOTS,
  avatarClip,
  avatarClock,
  avatarFailedShake,
  avatarFrame,
  avatarIdentitySeed,
  avatarLifeState,
  avatarPokeFrame,
  avatarPresence,
  avatarPresenceDot,
  avatarPresenceDotCount,
  avatarRestingBlink,
  avatarSchedulePose,
  avatarSleepZ,
  avatarThinkingDot,
  botAvatarActivity,
  botEyeInk,
  LOGO_AVATAR_EYE_INK,
  LOGO_AVATAR_ORGANIC_EYES,
  LOGO_AVATAR_ORGANIC_TRANSFORM,
  ORGANIC_AVATAR_VIEWBOX,
  organicAvatarEyeTilt,
  SHIPPED_BOT_AVATAR_EYES,
  SHIPPED_BOT_AVATAR_VIEWBOX,
  usesLogoAvatar,
} from "@ella/core";
import { useLingui } from "@lingui/react/macro";
import { memo, useEffect, useSyncExternalStore } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { G, Path, Rect } from "react-native-svg";
import type { AvatarLife } from "../lib/avatar-life";
import { useAvatarOnScreen, useLife, usePoke, useSettling } from "../lib/avatar-life";
import { useAvatarPresenceNow } from "../lib/avatar-presence";
import { mobileBotAvatarPresentation } from "../lib/bot-avatar";
import { mobileLogoAvatarActivity } from "../lib/logo-avatar-activity";
import { useMobileTokens } from "../lib/native";
import { LogoAvatar } from "./logo-avatar";
import { LogoAvatarBody } from "./logo-avatar-body";
import { NativeSymbol } from "./native-symbol";

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedText = Animated.createAnimatedComponent(Text);

const noPresenceSubscription = () => () => {};

/** The caller's last-seen time, or the live activity store's, for a sleeping avatar. */
function useObservedLastActive(
  identity: string | undefined,
  explicit: number | null | undefined,
  enabled: boolean,
): number | null {
  return useSyncExternalStore(
    enabled ? mobileLogoAvatarActivity.subscribe : noPresenceSubscription,
    () => explicit ?? (enabled ? mobileLogoAvatarActivity.getLastActiveAt(identity ?? "") : null),
    () => explicit ?? null,
  );
}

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
  return useAnimatedStyle(() => {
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
  /** When the bot last did anything; a long-resting bot sleeps. */
  lastActiveAt?: number | null;
}

/** Missing set metadata deliberately preserves every existing avatar. */
export const BotAvatar = memo(function BotAvatar(props: BotAvatarProps) {
  if (usesLogoAvatar(props)) {
    return <EllaBotAvatar {...props} />;
  }
  return <LegacyBotAvatar {...props} />;
});

function EllaBotAvatar({
  color,
  identity,
  size = 54,
  status,
  activity,
  composing = false,
  muted = false,
  motion = "static",
  pokeable = false,
  lastActiveAt,
}: BotAvatarProps) {
  const liveActivity = useSyncExternalStore(
    mobileLogoAvatarActivity.subscribe,
    () => mobileLogoAvatarActivity.getActivity(identity ?? "", status),
    (): LogoAvatarActivity => "idle",
  );
  const resolved = botAvatarActivity(
    { color, avatarSet: "ella" },
    activity ??
      (composing && (liveActivity === "working" || liveActivity === "idle")
        ? "writing"
        : liveActivity),
  );
  const observedLastActive = useObservedLastActive(identity, lastActiveAt, true);
  const presence = avatarPresence({
    status,
    lastActiveAt: observedLastActive,
    now: useAvatarPresenceNow(observedLastActive != null),
  });
  const showDots =
    avatarPresenceDotCount(presence) > 0 && resolved !== "writing" && motion !== "running";
  const shake = useFailedShake(presence, size);
  return (
    <Animated.View style={[{ width: size, height: size }, shake]}>
      <LogoAvatar
        color={color}
        identity={identity}
        size={size}
        activity={resolved}
        motion={motion}
        pokeable={pokeable}
        sleeping={presence === "asleep"}
      />
      {showDots ? <PresenceDots presence={presence} color={color} size={size} /> : null}
      {presence === "asleep" ? <SleepZs size={size} /> : null}
      {muted ? <MutedBadge size={size} /> : null}
    </Animated.View>
  );
}

/** The failed turn's single “no” shake, played once whenever a bot fails. */
function useFailedShake(presence: AvatarPresence, size: number) {
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = 0;
    if (presence !== "failed" || reduced) return;
    progress.value = withTiming(AVATAR_FAILED_SHAKE_SECONDS, {
      duration: AVATAR_FAILED_SHAKE_SECONDS * 1000,
      easing: Easing.linear,
    });
  }, [presence, reduced, progress]);
  return useAnimatedStyle(() => {
    if (presence !== "failed") return { transform: [] };
    const shake = avatarFailedShake(reduced ? 0 : progress.value);
    return {
      transform: [{ translateX: shake.translateX * size * 0.01 }, { rotate: `${shake.rotate}deg` }],
    };
  });
}

/** Three pulsing dots beside a working bot, a single held dot beside one waiting on you. */
function PresenceDots({
  presence,
  color,
  size,
}: {
  presence: AvatarPresence;
  color: string;
  size: number;
}) {
  const count = avatarPresenceDotCount(presence);
  const reduced = useReducedMotion();
  const { t } = useLingui();
  const seconds = useSharedValue(0);
  useEffect(() => {
    seconds.value = 0;
    if (!count || reduced) return;
    seconds.value = withRepeat(
      withTiming(12, { duration: 12_000, easing: Easing.linear }),
      -1,
      false,
    );
    return () => cancelAnimation(seconds);
  }, [count, reduced, seconds]);
  if (count === 0) return null;
  const dot = Math.max(3, Math.round(size * 0.11));
  const gap = Math.max(2, Math.round(dot * 0.55));
  return (
    <View
      accessible
      accessibilityLabel={presence === "waiting" ? t`Waiting for you` : t`Working`}
      pointerEvents="none"
      style={{
        position: "absolute",
        right: -dot - 1,
        top: Math.round(size * 0.04),
        flexDirection: "row",
      }}
    >
      {Array.from({ length: count }, (_, index) => (
        <PresenceDot
          key={index}
          index={index}
          count={count}
          color={color}
          size={dot}
          gap={gap}
          seconds={seconds}
          reduced={reduced}
        />
      ))}
    </View>
  );
}

function PresenceDot({
  index,
  count,
  color,
  size,
  gap,
  seconds,
  reduced,
}: {
  index: number;
  count: number;
  color: string;
  size: number;
  gap: number;
  seconds: SharedValue<number>;
  reduced: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const frame = reduced
      ? { opacity: count > 1 ? 0.75 : 0.6, scale: 1, lift: 0 }
      : avatarPresenceDot(index, count, seconds.value);
    return {
      opacity: frame.opacity,
      transform: [{ translateY: frame.lift * (size / 2) }, { scale: frame.scale }],
    };
  });
  return (
    <Animated.View
      style={[
        {
          width: size,
          height: size,
          marginLeft: index === 0 ? 0 : gap,
          borderRadius: size,
          backgroundColor: color,
        },
        style,
      ]}
    />
  );
}

/** The drifting “z”s of a sleeping bot. */
function SleepZs({ size }: { size: number }) {
  const reduced = useReducedMotion();
  const seconds = useSharedValue(0);
  useEffect(() => {
    seconds.value = 0;
    if (reduced) return;
    seconds.value = withRepeat(
      withTiming(6.4, { duration: 6400, easing: Easing.linear }),
      -1,
      false,
    );
    return () => cancelAnimation(seconds);
  }, [reduced, seconds]);
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        right: -size * 0.06,
        top: -size * 0.04,
        width: size * 0.5,
        height: size * 0.6,
      }}
    >
      {[0, 1].map((index) => (
        <SleepZ key={index} index={index} size={size} seconds={seconds} reduced={reduced} />
      ))}
    </View>
  );
}

function SleepZ({
  index,
  size,
  seconds,
  reduced,
}: {
  index: number;
  size: number;
  seconds: SharedValue<number>;
  reduced: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const frame = reduced
      ? { opacity: index === 0 ? 0.8 : 0.4, x: 0.05 + index * 0.06, y: -index * 0.12, scale: 0.7 }
      : avatarSleepZ(seconds.value, index);
    return {
      opacity: frame.opacity,
      transform: [
        { translateX: frame.x * size },
        { translateY: frame.y * size },
        { scale: frame.scale },
      ],
    };
  });
  return (
    <AnimatedText
      style={[
        {
          position: "absolute",
          bottom: 0,
          left: 0,
          fontSize: Math.max(8, Math.round(size * 0.3)),
          fontWeight: "600",
        },
        style,
      ]}
    >
      <Text>z</Text>
    </AnimatedText>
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

function LegacyBotAvatar({
  color,
  size = 54,
  status,
  identity,
  muted = false,
  motion = "static",
  composing = false,
  pokeable = false,
  lastActiveAt,
}: {
  color: string;
  size?: number;
  status?: string;
  identity?: string;
  muted?: boolean;
  /**
   * How the avatar may move: still (the default), lazy (inbox rows and pinned chats: still
   * at rest, moving while the bot is busy), live (the call card: also blinks at rest) or
   * running (the activity mark in a chat).
   */
  motion?: AvatarMotionMode;
  /**
   * The bot is writing its reply: a moving avatar turns into the typing dots, and no avatar
   * shows the working dot.
   */
  composing?: boolean;
  /** A tap plays a little reaction (the activity mark). */
  pokeable?: boolean;
  /** When the bot last did anything; a long-resting bot sleeps. */
  lastActiveAt?: number | null;
}) {
  const tokens = useMobileTokens();
  const state = avatarLifeState(status, composing);
  const observedLastActive = useObservedLastActive(identity, lastActiveAt, false);
  const presence = avatarPresence({
    status,
    lastActiveAt: observedLastActive,
    now: useAvatarPresenceNow(observedLastActive != null),
  });
  const shake = useFailedShake(presence, size);
  const parsed = mobileBotAvatarPresentation(color);
  const fillColor = parsed.kind === "shape" || parsed.kind === "color" ? parsed.color : color;
  const eyeColor = botEyeInk(fillColor, tokens);
  const onScreen = useAvatarOnScreen();
  const reducedMotion = useReducedMotion();
  const settling = useSettling(state);
  const clock = avatarClock({
    mode: motion,
    onScreen,
    hasEyes: parsed.kind !== "image",
    size,
    state,
    settling,
    reducedMotion,
  });
  const life = useLife(state, clock, size, motion);
  const poke = usePoke(life, pokeable && clock === "running");
  const bodyStyle = useBodyStyle(life, size);
  const picture =
    parsed.kind === "image" && parsed.imageUrl ? (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          overflow: "hidden",
          // A plain circle holds the photo's place while it loads, or if it fails to.
          backgroundColor: tokens.secondary,
        }}
      >
        <Image source={{ uri: parsed.imageUrl }} style={{ width: size, height: size }} />
      </View>
    ) : parsed.kind === "shape" ? (
      <ShippedShapeAvatar
        color={parsed.color}
        eyeColor={eyeColor}
        shapePath={parsed.shapePath}
        size={size}
        life={life}
        bodyStyle={bodyStyle}
      />
    ) : (
      <OrganicAvatar
        color={fillColor}
        identity={identity}
        size={size}
        life={life}
        bodyStyle={bodyStyle}
      />
    );
  const avatar = (
    <Animated.View style={[{ width: size, height: size }, shake]}>
      {picture}
      {parsed.kind !== "image" && clock !== "still" ? (
        <ThinkingDots color={fillColor} size={size} life={life} />
      ) : null}
      {presence !== "idle" && presence !== "failed" && !composing && motion !== "running" ? (
        <PresenceDots presence={presence} color={fillColor} size={size} />
      ) : null}
      {presence === "asleep" ? <SleepZs size={size} /> : null}
      {muted ? <MutedBadge size={size} /> : null}
    </Animated.View>
  );
  // A tap is a little toy, not an action, so it stays out of the accessibility tree.
  return pokeable ? (
    <Pressable accessible={false} onPress={poke}>
      {avatar}
    </Pressable>
  ) : (
    avatar
  );
}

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
  const style = useAnimatedStyle(() => {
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
  return <Animated.View style={[{ position: "absolute", backgroundColor: color }, style]} />;
}

type BodyStyle = ReturnType<typeof useAnimatedStyle>;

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
  return [useAnimatedProps(eyeProps(eyes.leftCx)), useAnimatedProps(eyeProps(eyes.rightCx))];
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
    <Animated.View style={[{ width: size, height: size }, bodyStyle]}>
      <Svg width={size} height={size} viewBox={SHIPPED_BOT_AVATAR_VIEWBOX}>
        <Path d={shapePath} fill={color} />
        <G fill={eyeColor}>
          <AnimatedRect animatedProps={leftEye} width={eyes.width} rx={eyes.width / 2} />
          <AnimatedRect animatedProps={rightEye} width={eyes.width} rx={eyes.width / 2} />
        </G>
      </Svg>
    </Animated.View>
  );
}

function OrganicAvatar({
  color,
  identity,
  size,
  life,
  bodyStyle,
}: {
  color: string;
  identity?: string;
  size: number;
  life: AvatarLife;
  bodyStyle: BodyStyle;
}) {
  const seed = avatarIdentitySeed(identity || color || "#8B5CF6");
  const eyes = LOGO_AVATAR_ORGANIC_EYES;
  const [leftEye, rightEye] = useBarEyes(eyes, ORGANIC_AVATAR_VIEWBOX, life);
  return (
    <Animated.View style={[{ width: size, height: size }, bodyStyle]}>
      <Svg width={size} height={size} viewBox={ORGANIC_AVATAR_VIEWBOX}>
        <G transform={LOGO_AVATAR_ORGANIC_TRANSFORM}>
          <LogoAvatarBody accent={color} />
        </G>
        <G transform={`rotate(${organicAvatarEyeTilt(seed)})`}>
          {[leftEye, rightEye].map((props, index) => (
            <AnimatedRect
              key={index}
              animatedProps={props}
              width={eyes.width}
              rx={eyes.width / 2}
              fill={LOGO_AVATAR_EYE_INK}
            />
          ))}
        </G>
      </Svg>
    </Animated.View>
  );
}
