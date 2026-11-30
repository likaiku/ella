import { parseBotAvatarValue } from "@ella/contracts";
import type { LogoAvatarActivity } from "@ella/core";
import {
  LOGO_AVATAR_ART,
  LOGO_AVATAR_BODY_Y,
  LOGO_AVATAR_EYE_INK,
  LOGO_AVATAR_EYES,
  LOGO_AVATAR_MOTION_TRACKS,
  LOGO_AVATAR_VIEWBOX,
  logoAvatarPose,
  logoAvatarTraits,
} from "@ella/core";
import type { CSSProperties } from "react";
import { memo, useId, useMemo } from "react";
import { EASE_IN_OUT, EASE_OUT, SPRING_LAYOUT } from "./beui/ease.js";
import {
  AnimatePresence,
  beuiMotion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "./beui/motion.js";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";
import { LogoAvatarBody } from "./logo-avatar-body.js";
import "./logo-avatar.css";

/** Generated vector logo renderer. BotAvatar owns set selection and custom images. */
const eyes = LOGO_AVATAR_EYES;
type Track = readonly (readonly [number, number])[];

function track(track: Track, side = 1) {
  return {
    values: track.map(([, value]) => value * side),
    times: track.map(([time]) => time),
  };
}

const IDLE_SCAN = track(LOGO_AVATAR_MOTION_TRACKS.idleX);
const IDLE_SCAN_Y = track(LOGO_AVATAR_MOTION_TRACKS.idleY);
const BREATHE = track(LOGO_AVATAR_MOTION_TRACKS.breathe);
const BLINK = track(LOGO_AVATAR_MOTION_TRACKS.blink);
const READING_X = track(LOGO_AVATAR_MOTION_TRACKS.readingX);
const READING_Y = track(LOGO_AVATAR_MOTION_TRACKS.readingY);
const READING_LID = track(LOGO_AVATAR_MOTION_TRACKS.readingLid);
const WRITING_Y = track(LOGO_AVATAR_MOTION_TRACKS.writingY);
const BODY_Y = track(LOGO_AVATAR_MOTION_TRACKS.bodyY);
const THINKING_Y = track(LOGO_AVATAR_MOTION_TRACKS.thinkingY);
const THINKING_LID = track(LOGO_AVATAR_MOTION_TRACKS.thinkingLid);
const COMPUTER_X = track(LOGO_AVATAR_MOTION_TRACKS.computerX);
const COMPUTER_Y = track(LOGO_AVATAR_MOTION_TRACKS.computerY);

export const LogoAvatar = memo(function LogoAvatar({
  activity = "idle",
  size = 38,
  avatarValue,
  identity,
  label,
  asleep = false,
  motion: motionEnabled = true,
  className,
}: {
  activity?: LogoAvatarActivity;
  size?: number;
  avatarValue?: string;
  identity?: string;
  label?: string;
  asleep?: boolean;
  motion?: boolean;
  className?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const parsed = useMemo(
    () => (avatarValue ? parseBotAvatarValue(avatarValue) : null),
    [avatarValue],
  );
  const traits = useMemo(
    () =>
      logoAvatarTraits(
        identity || (parsed && "color" in parsed ? parsed.color : "default"),
        parsed && "color" in parsed ? parsed.color : undefined,
      ),
    [identity, parsed],
  );
  const canMove = motionEnabled && size >= 24;
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(canMove);
  const reduce = useReducedMotion() || reducedMotion;
  const running = canMove && visible && !reduce && !asleep;
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const gazeX = useSpring(pointerX, SPRING_LAYOUT);
  const gazeY = useSpring(pointerY, SPRING_LAYOUT);
  const eyeInk = LOGO_AVATAR_EYE_INK;
  const period = traits.periods[activity] / 1000;
  const loop = running
    ? { duration: period, ease: EASE_IN_OUT, repeat: Infinity, delay: -traits.phase * period }
    : { duration: 0 };
  const thinkingX = track(LOGO_AVATAR_MOTION_TRACKS.thinkingX, traits.side);
  const scan =
    activity === "idle"
      ? IDLE_SCAN
      : activity === "reading"
        ? READING_X
        : activity === "thinking"
          ? thinkingX
          : activity === "computer"
            ? COMPUTER_X
            : undefined;
  const scanY =
    activity === "idle"
      ? IDLE_SCAN_Y
      : activity === "reading"
        ? READING_Y
        : activity === "thinking"
          ? THINKING_Y
          : activity === "computer"
            ? COMPUTER_Y
            : activity === "writing"
              ? WRITING_Y
              : undefined;
  const lid =
    activity === "reading" ? READING_LID : activity === "thinking" ? THINKING_LID : undefined;
  const gazeBase = asleep
    ? { x: 0, y: 0, scaleY: 0.06 }
    : {
        reading: { x: -10, y: -5, scaleY: 0.76 },
        writing: { x: 0, y: 10, scaleY: 0.62 },
        thinking: { x: -3 * traits.side, y: -4, scaleY: 0.8 },
        computer: { x: 0, y: 0, scaleY: 1.12 },
        error: { x: 0, y: 0, scaleY: 0.68 },
        waiting: { x: 0, y: 0, scaleY: 0.9 },
        idle: { x: 0, y: 0, scaleY: 1 },
        working: { x: 0, y: 0, scaleY: 1 },
      };

  return (
    <svg
      ref={ref}
      viewBox={LOGO_AVATAR_VIEWBOX}
      width={size}
      height={size}
      className={cn("ella-logo-avatar shrink-0", className)}
      data-activity={activity}
      data-working={activity !== "idle" && activity !== "error"}
      data-asleep={asleep}
      data-vector-body="true"
      data-motion={canMove}
      data-hover-blink={motionEnabled}
      data-small={size < 24}
      data-compact={size <= 38}
      data-avatar-motion={canMove}
      data-paused={!running}
      data-color={traits.color}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      onPointerMove={
        canMove && !reduce
          ? (event) => {
              if (event.pointerType !== "mouse") return;
              const avatar = event.currentTarget;
              const bounds = avatar.getBoundingClientRect();
              pointerX.set((event.clientX - bounds.left - bounds.width / 2) * (8 / size));
              pointerY.set((event.clientY - bounds.top - bounds.height / 2) * (6 / size));
            }
          : undefined
      }
      onPointerLeave={
        canMove && !reduce
          ? () => {
              pointerX.set(0);
              pointerY.set(0);
            }
          : undefined
      }
      style={
        {
          "--logo-task-stroke": Math.max(2.4, 100 / Math.max(1, size)),
          "--logo-eye-light": LOGO_AVATAR_ART[1].colors[0],
        } as CSSProperties
      }
    >
      <defs>
        <clipPath id={`logo-plate-${id}`}>
          <rect width="100" height="100" rx="23" />
        </clipPath>
        <linearGradient id={`logo-eye-${id}`} x2="0.8" y2="1">
          <stop stopColor={eyeInk} stopOpacity="0.8" />
          <stop offset="0.35" stopColor={eyeInk} />
          <stop offset="1" stopColor={eyeInk} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#logo-plate-${id})`}>
        <rect className="logo-avatar-plate" width="100" height="100" rx="23" />
        <AnimatePresence initial={false}>
          <beuiMotion.g
            key={activity}
            className="logo-avatar-layer"
            data-logo-layer={activity}
            data-activity={activity}
            initial={running ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: running ? 0.18 : 0, ease: EASE_OUT }}
          >
            <beuiMotion.g
              className="logo-avatar-body"
              style={{ transformOrigin: "50px 84px" }}
              initial={false}
              animate={
                running
                  ? activity === "working"
                    ? { scale: BREATHE.values }
                    : activity === "writing"
                      ? { y: BODY_Y.values }
                      : { scale: 1, y: 0 }
                  : { scale: 1, y: 0 }
              }
              transition={activity === "working" || activity === "writing" ? loop : { duration: 0 }}
            >
              <g transform={logoAvatarPose(activity)}>
                <g transform={`translate(0 ${LOGO_AVATAR_BODY_Y})`}>
                  <LogoAvatarBody
                    id={`${id}-${activity}`}
                    accent={avatarValue ? traits.color : undefined}
                  />
                  <beuiMotion.g
                    className="logo-avatar-gaze"
                    style={canMove && !reduce ? { x: gazeX, y: gazeY } : undefined}
                  >
                    <beuiMotion.g
                      className="logo-avatar-scan"
                      initial={false}
                      animate={
                        running && scan && scanY
                          ? { x: scan.values, y: scanY.values }
                          : { x: gazeBase.x, y: gazeBase.y }
                      }
                      transition={
                        running && scan && scanY
                          ? {
                              x: { ...loop, times: scan.times },
                              y: { ...loop, times: scanY.times },
                            }
                          : { duration: 0 }
                      }
                    >
                      {[eyes.leftCx, eyes.rightCx].map((x, index) => (
                        <beuiMotion.g
                          key={x}
                          className="logo-avatar-eye-hover"
                          style={{ transformOrigin: `${x}px ${eyes.cy}px` }}
                          initial={false}
                          animate={running ? { scaleY: BLINK.values } : { scaleY: 1 }}
                          transition={
                            running
                              ? {
                                  duration: 0.16,
                                  ease: EASE_IN_OUT,
                                  times: BLINK.times,
                                  repeat: Infinity,
                                  repeatDelay: Math.max(0, traits.blinkMs / 1000 - 0.16),
                                  delay: traits.blinkDelayMs / 1000 + index * 0.02,
                                }
                              : { duration: 0 }
                          }
                        >
                          <beuiMotion.g
                            className={`logo-avatar-eye-lid logo-avatar-eye-${index}`}
                            style={{ transformOrigin: `${x}px ${eyes.cy}px` }}
                            initial={false}
                            animate={
                              running && lid ? { scaleY: lid.values } : { scaleY: gazeBase.scaleY }
                            }
                            transition={
                              running && lid ? { ...loop, times: lid.times } : { duration: 0 }
                            }
                          >
                            <g
                              className="logo-avatar-eye"
                              style={{ transformOrigin: `${x}px ${eyes.cy}px` }}
                            >
                              <ellipse
                                cx={x}
                                cy={eyes.cy}
                                rx={eyes.width / 2}
                                ry={eyes.height / 2}
                                fill={`url(#logo-eye-${id})`}
                              />
                              <ellipse
                                className="logo-avatar-glint"
                                cx={x - 1.2}
                                cy={eyes.cy - 3.6}
                                rx="1.4"
                                ry="2.2"
                              />
                            </g>
                          </beuiMotion.g>
                        </beuiMotion.g>
                      ))}
                    </beuiMotion.g>
                  </beuiMotion.g>
                </g>
              </g>
              <LogoAvatarTask
                id={`${id}-${activity}`}
                activity={activity}
                running={running}
                duration={period}
              />
            </beuiMotion.g>
          </beuiMotion.g>
        </AnimatePresence>
      </g>
      <rect className="logo-avatar-outline" x="0.5" y="0.5" width="99" height="99" rx="22.5" />
    </svg>
  );
});

/** Small illustrative task cues; these do not claim live pointer/key telemetry. */
function LogoAvatarTask({
  id,
  activity,
  running,
  duration,
}: {
  id: string;
  activity: LogoAvatarActivity;
  running: boolean;
  duration: number;
}) {
  const loop = running ? { duration, ease: EASE_IN_OUT, repeat: Infinity } : { duration: 0 };
  if (activity === "reading") {
    const x = track(LOGO_AVATAR_MOTION_TRACKS.pageX);
    const y = track(LOGO_AVATAR_MOTION_TRACKS.pageY);
    return (
      <g className="logo-avatar-task logo-avatar-book">
        <defs>
          <clipPath id={`book-pages-${id}`} clipPathUnits="userSpaceOnUse">
            <path
              d="M26 79Q37 75 47 80V91Q37 87 26 91ZM53 80Q63 75 74 79V91Q63 87 53 91Z"
              fill="white"
              stroke="none"
            />
          </clipPath>
        </defs>
        <path
          className="logo-avatar-task-surface"
          d="M22 76Q36 71 50 77Q64 71 78 76V96Q64 91 50 97Q36 91 22 96Z"
        />
        <path d="M50 77V97" />
        <g className="logo-avatar-task-ink" clipPath={`url(#book-pages-${id})`}>
          <path d="M28 84H43M57 84H72" opacity="0.8" />
          <beuiMotion.path
            className="logo-avatar-page-cursor logo-avatar-task-detail"
            d="M27 81.5H36"
            initial={false}
            animate={running ? { x: x.values, y: y.values } : { x: 0, y: 0 }}
            transition={
              running ? { x: { ...loop, times: x.times }, y: { ...loop, times: y.times } } : loop
            }
          />
        </g>
      </g>
    );
  }
  if (activity === "writing") {
    const left = track(LOGO_AVATAR_MOTION_TRACKS.keyLeft);
    const right = track(LOGO_AVATAR_MOTION_TRACKS.keyRight);
    const leftY = track(LOGO_AVATAR_MOTION_TRACKS.keyLeftY);
    const rightY = track(LOGO_AVATAR_MOTION_TRACKS.keyRightY);
    return (
      <g className="logo-avatar-task logo-avatar-keyboard">
        <defs>
          <clipPath id={`keyboard-bed-${id}`} clipPathUnits="userSpaceOnUse">
            <rect x="26" y="78" width="48" height="16" rx="1" fill="white" stroke="none" />
          </clipPath>
        </defs>
        <rect className="logo-avatar-task-surface" x="22" y="75" width="56" height="22" rx="3" />
        <g className="logo-avatar-task-ink" clipPath={`url(#keyboard-bed-${id})`}>
          <beuiMotion.path
            className="logo-avatar-key-left"
            d="M29 82H35M40 82H46"
            initial={false}
            animate={running ? { opacity: left.values, y: leftY.values } : { opacity: 0.7, y: 0 }}
            transition={running ? { ...loop, times: left.times } : loop}
          />
          <beuiMotion.path
            className="logo-avatar-key-right"
            d="M54 82H60M65 82H71"
            initial={false}
            animate={running ? { opacity: right.values, y: rightY.values } : { opacity: 0.7, y: 0 }}
            transition={running ? { ...loop, times: right.times } : loop}
          />
          <path d="M36 90H64" opacity="0.85" />
        </g>
      </g>
    );
  }
  if (activity === "computer") {
    const x = track(LOGO_AVATAR_MOTION_TRACKS.pointerX);
    const y = track(LOGO_AVATAR_MOTION_TRACKS.pointerY);
    const selection = track(LOGO_AVATAR_MOTION_TRACKS.selection);
    return (
      <g className="logo-avatar-task logo-avatar-monitor">
        <defs>
          <clipPath id={`screen-area-${id}`} clipPathUnits="userSpaceOnUse">
            <rect x="25" y="74.5" width="50" height="20" rx="1" fill="white" stroke="none" />
          </clipPath>
        </defs>
        <rect className="logo-avatar-task-surface" x="22" y="72" width="56" height="24" rx="3" />
        <path className="logo-avatar-task-detail" d="M47 96V98M39 98H61" />
        <g className="logo-avatar-task-ink" clipPath={`url(#screen-area-${id})`}>
          <beuiMotion.rect
            className="logo-avatar-selection logo-avatar-task-detail"
            x="53"
            y="80"
            width="16"
            height="11"
            rx="1"
            initial={false}
            animate={running ? { opacity: selection.values } : { opacity: 0 }}
            transition={running ? { ...loop, times: selection.times } : loop}
          />
          <g transform="translate(31 75)">
            <beuiMotion.g
              className="logo-avatar-pointer"
              initial={false}
              animate={running ? { x: x.values, y: y.values } : { x: 0, y: 0 }}
              transition={
                running ? { x: { ...loop, times: x.times }, y: { ...loop, times: y.times } } : loop
              }
            >
              <path
                className="logo-avatar-pointer-fill"
                d="M0 0V14L3.5 10.5L8 16L11 14L7 8.5L14 7Z"
              />
            </beuiMotion.g>
          </g>
        </g>
      </g>
    );
  }
  return null;
}
