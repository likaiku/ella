import type { AvatarClipName, AvatarEyes, AvatarSegment } from "@ella/core";
import {
  AVATAR_CLIP_POOLS,
  AVATAR_COMPACT_SIZE,
  AVATAR_MOTION_UNITS,
  AVATAR_REST_POSE,
  AVATAR_STILL_MAX_SIZE,
  avatarEyeRects,
  avatarFrame,
  avatarIdentitySeed,
  avatarSchedule,
  avatarSchedulePose,
  botEyeTone,
  ORGANIC_AVATAR_EYES,
  ORGANIC_AVATAR_VIEWBOX,
  organicAvatarEyeTilt,
  organicAvatarPath,
  shippedHash,
  shippedRandom,
} from "@ella/core";
import { memo, useMemo } from "react";
import { EASE_IN_OUT } from "./beui/ease.js";
import { beuiMotion } from "./beui/motion.js";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";

const eyes = ORGANIC_AVATAR_EYES;
/** View-box units per motion unit (the view box is 120 wide). */
const UNITS_PER_MOTION = 120 / AVATAR_MOTION_UNITS;

type OrganicActivity = "idle" | "working";

export interface OrganicAvatarProps {
  color: string;
  identity?: string;
  size?: number;
  activity?: OrganicActivity;
  /** Fixed eye ink, for the brand mark; a bot's eyes stay cut-outs in the page color. */
  eyeColor?: string;
  className?: string;
}

function scheduleFor(pool: readonly AvatarClipName[], salt: string) {
  return avatarSchedule(
    pool,
    0,
    AVATAR_REST_POSE,
    shippedRandom(shippedHash(`organic-avatar/${salt}`)),
  );
}

function timelineLength(segments: readonly AvatarSegment[]): number {
  const last = segments[segments.length - 1];
  return last ? last.start + last.duration : 0;
}

/** Sample Ella's deterministic identity clips into BEUI/Motion keyframe tracks. */
function useOrganicTrack(activity: OrganicActivity, seed: number, size: number) {
  return useMemo(() => {
    const pool =
      activity === "working"
        ? AVATAR_CLIP_POOLS.working
        : size < AVATAR_COMPACT_SIZE
          ? AVATAR_CLIP_POOLS.compactIdle
          : AVATAR_CLIP_POOLS.ambient;
    const segments = scheduleFor(pool, `${seed}/${activity}`);
    const duration = timelineLength(segments);
    const frames = Array.from({ length: 25 }, (_, index) =>
      avatarFrame(avatarSchedulePose(segments, (duration * index) / 24), 1),
    );
    return {
      duration,
      x: frames.map((frame) => Math.round(frame.translateX * 120 * 100) / 100),
      y: frames.map((frame) => Math.round(frame.translateY * 120 * 100) / 100),
      rotate: frames.map((frame) => Math.round(frame.rotate * 100) / 100),
      scaleX: frames.map((frame) => Math.round(frame.scaleX * 1000) / 1000),
      scaleY: frames.map((frame) => Math.round(frame.scaleY * 1000) / 1000),
      eyeX: frames.map((frame) => Math.round(frame.eyeX * UNITS_PER_MOTION * 100) / 100),
      eyeY: frames.map((frame) => Math.round(frame.eyeY * UNITS_PER_MOTION * 100) / 100),
      eyeYPosition: frames.map((frame) => {
        const height = eyes.height * Math.min(Math.max(frame.lid, 0), 1);
        return Math.round((eyes.cy - height / 2) * 100) / 100;
      }),
      eyeHeight: frames.map(
        (frame) => Math.round(eyes.height * Math.min(Math.max(frame.lid, 0), 1) * 100) / 100,
      ),
    };
  }, [activity, seed, size]);
}

/** Ella's single-colour geometry, animated by canonical BEUI easing and Motion tracks. */
export const OrganicAvatar = memo(function OrganicAvatar({
  color,
  identity,
  size = 38,
  activity = "idle",
  eyeColor,
  className,
}: OrganicAvatarProps) {
  const seed = useMemo(() => avatarIdentitySeed(identity || color || "ella"), [identity, color]);
  const path = useMemo(() => organicAvatarPath(seed), [seed]);
  const tilt = organicAvatarEyeTilt(seed);
  const canMove = size >= AVATAR_STILL_MAX_SIZE;
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(canMove);
  const running = canMove && visible && !reducedMotion;
  const track = useOrganicTrack(activity, seed, size);
  const transition = running
    ? { duration: track.duration, ease: EASE_IN_OUT, repeat: Infinity }
    : { duration: 0 };

  return (
    <svg
      ref={ref}
      viewBox={ORGANIC_AVATAR_VIEWBOX}
      aria-hidden="true"
      className={cn("ella-organic-avatar overflow-visible select-none", className)}
      data-activity={activity}
      data-shape-family={seed % 10}
      data-eye-pattern={seed % 4}
      data-avatar-motion={canMove}
      data-paused={!running}
      style={{ width: size, height: size, flex: "none" }}
    >
      <beuiMotion.g
        className="ella-organic-avatar-body"
        style={{ transformOrigin: "60px 60px" }}
        initial={false}
        animate={
          running
            ? {
                x: track.x,
                y: track.y,
                rotate: track.rotate,
                scaleX: track.scaleX,
                scaleY: track.scaleY,
              }
            : { x: 0, y: 0, rotate: 0, scaleX: 1, scaleY: 1 }
        }
        transition={transition}
      >
        <path
          d={path}
          fill={color}
          stroke={color}
          className="ella-organic-avatar-shape"
          style={{
            filter:
              activity === "working"
                ? `drop-shadow(0 0 ${Math.round(size * 0.16)}px ${color})`
                : "drop-shadow(0 2px 3px rgba(0,0,0,.34))",
          }}
        />
        <g className={eyeColor ? undefined : eyeFill(color)} transform={`rotate(${tilt})`}>
          <beuiMotion.g
            initial={false}
            animate={running ? { x: track.eyeX, y: track.eyeY } : { x: 0, y: 0 }}
            transition={transition}
          >
            {avatarEyeRects(eyes).map((rect) =>
              running ? (
                <beuiMotion.rect
                  key={rect.x}
                  {...rect}
                  fill={eyeColor}
                  initial={false}
                  animate={{ y: track.eyeYPosition, height: track.eyeHeight }}
                  transition={transition}
                />
              ) : (
                <rect key={rect.x} {...rect} fill={eyeColor} />
              ),
            )}
          </beuiMotion.g>
        </g>
      </beuiMotion.g>
    </svg>
  );
});

/** The pair as rounded bars, shared with the shipped studio shapes. */
export function BarEyes({ eyes }: { eyes: AvatarEyes }) {
  return avatarEyeRects(eyes).map((rect) => <rect key={rect.x} {...rect} />);
}

/** Eyes are cut-outs in the page color unless the body is nearly white or black. */
export function eyeFill(bodyHex: string): string {
  const tone = botEyeTone(bodyHex);
  if (tone === "dark") return "fill-foreground dark:fill-background";
  if (tone === "light") return "fill-background dark:fill-foreground";
  return "fill-background";
}
