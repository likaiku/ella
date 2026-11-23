import type { AvatarClipName, AvatarEyes, AvatarPose, AvatarSegment } from "@ella/core";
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
import type { RefObject } from "react";
import { memo, useEffect, useMemo, useRef } from "react";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";

const eyes = ORGANIC_AVATAR_EYES;
/** View-box units per motion unit (the view box is 120 wide). */
const UNITS_PER_MOTION = 120 / AVATAR_MOTION_UNITS;
/** A slow breath under the clips: seconds per cycle and how far the body swells. */
const BREATH = { seconds: 5.5, depth: 0.018 };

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

/** The single-colour organic face, alive: it breathes, blinks and looks around. */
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
  const bodyRef = useRef<SVGGElement>(null);
  const gazeRef = useRef<SVGGElement>(null);
  const leftEyeRef = useRef<SVGRectElement>(null);
  const rightEyeRef = useRef<SVGRectElement>(null);
  const enabled = canMove && visible && !reducedMotion;
  useOrganicLife({
    enabled,
    activity,
    seed,
    size,
    tilt,
    bodyRef,
    gazeRef,
    leftEyeRef,
    rightEyeRef,
  });

  return (
    <svg
      ref={ref}
      viewBox={ORGANIC_AVATAR_VIEWBOX}
      aria-hidden="true"
      className={cn("ella-organic-avatar overflow-visible select-none", className)}
      data-activity={activity}
      data-working={activity === "working"}
      data-shape-family={seed % 10}
      data-eye-pattern={seed % 4}
      data-paused={!enabled}
      style={{ width: size, height: size, flex: "none" }}
    >
      <g ref={bodyRef} className="ella-organic-avatar-body">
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
        <g
          ref={gazeRef}
          className={eyeColor ? undefined : eyeFill(color)}
          transform={`rotate(${tilt})`}
        >
          {avatarEyeRects(eyes).map((rect, index) => (
            <rect
              key={rect.x}
              ref={index === 0 ? leftEyeRef : rightEyeRef}
              {...rect}
              fill={eyeColor}
            />
          ))}
        </g>
      </g>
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

/** One animation frame callback shared by every organic avatar on the page. */
const frameListeners = new Set<(now: number) => void>();
let frameRequest = 0;

function tick(now: number) {
  for (const listener of frameListeners) listener(now);
  frameRequest = frameListeners.size > 0 ? requestAnimationFrame(tick) : 0;
}

function subscribeFrame(listener: (now: number) => void) {
  frameListeners.add(listener);
  if (!frameRequest) frameRequest = requestAnimationFrame(tick);
  return () => {
    frameListeners.delete(listener);
    if (frameListeners.size === 0 && frameRequest) {
      cancelAnimationFrame(frameRequest);
      frameRequest = 0;
    }
  };
}

function scheduleFor(pool: readonly AvatarClipName[], from: AvatarPose, salt: string) {
  return avatarSchedule(pool, 0, from, shippedRandom(shippedHash(`organic-avatar/${salt}`)));
}

function timelineLength(segments: readonly AvatarSegment[]): number {
  const last = segments[segments.length - 1];
  return last ? last.start + last.duration : 0;
}

const round = (value: number) => Math.round(value * 100) / 100;

function useOrganicLife({
  enabled,
  activity,
  seed,
  size,
  tilt,
  bodyRef,
  gazeRef,
  leftEyeRef,
  rightEyeRef,
}: {
  enabled: boolean;
  activity: OrganicActivity;
  seed: number;
  size: number;
  tilt: number;
  bodyRef: RefObject<SVGGElement | null>;
  gazeRef: RefObject<SVGGElement | null>;
  leftEyeRef: RefObject<SVGRectElement | null>;
  rightEyeRef: RefObject<SVGRectElement | null>;
}) {
  // Where the face is right now, so a change of activity bridges from it instead of jumping.
  const poseRef = useRef<AvatarPose>(AVATAR_REST_POSE);
  useEffect(() => {
    const body = bodyRef.current;
    const gaze = gazeRef.current;
    const left = leftEyeRef.current;
    const right = rightEyeRef.current;
    if (!body || !gaze || !left || !right) return;
    const restY = eyes.cy - eyes.height / 2;
    const reset = () => {
      poseRef.current = AVATAR_REST_POSE;
      body.removeAttribute("transform");
      gaze.setAttribute("transform", `translate(0 0) rotate(${tilt})`);
      for (const eye of [left, right]) {
        eye.setAttribute("y", `${restY}`);
        eye.setAttribute("height", `${eyes.height}`);
      }
    };
    if (!enabled) {
      reset();
      return;
    }
    const pool =
      activity === "working"
        ? AVATAR_CLIP_POOLS.working
        : size < AVATAR_COMPACT_SIZE
          ? AVATAR_CLIP_POOLS.compactIdle
          : AVATAR_CLIP_POOLS.ambient;
    let segments = scheduleFor(pool, poseRef.current, `${seed}/${activity}`);
    let startedAt = performance.now();
    let total = timelineLength(segments);
    const apply = (now: number) => {
      let seconds = (now - startedAt) / 1000;
      if (seconds >= total) {
        const home = avatarSchedulePose(segments, total);
        segments = scheduleFor(pool, home, `${seed}/${activity}/${Math.round(now)}`);
        startedAt = now;
        seconds = 0;
        total = timelineLength(segments);
      }
      const next = avatarSchedulePose(segments, seconds);
      poseRef.current = next;
      const frame = avatarFrame(next, 1);
      const breath = 1 + BREATH.depth * Math.sin((seconds / BREATH.seconds) * Math.PI * 2);
      body.setAttribute(
        "transform",
        `translate(${round(frame.translateX * 120)} ${round(frame.translateY * 120)}) rotate(${round(frame.rotate)}) scale(${round(frame.scaleX * (2 - breath))} ${round(frame.scaleY * breath)})`,
      );
      gaze.setAttribute(
        "transform",
        `translate(${round(frame.eyeX * UNITS_PER_MOTION)} ${round(frame.eyeY * UNITS_PER_MOTION)}) rotate(${tilt})`,
      );
      const height = eyes.height * Math.min(Math.max(frame.lid, 0), 1);
      for (const eye of [left, right]) {
        eye.setAttribute("y", `${round(eyes.cy - height / 2)}`);
        eye.setAttribute("height", `${round(height)}`);
      }
    };
    apply(performance.now());
    return subscribeFrame(apply);
  }, [enabled, activity, seed, size, tilt, bodyRef, gazeRef, leftEyeRef, rightEyeRef]);
}
