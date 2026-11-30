import type { BotAvatarSet, BotColorDef } from "@ella/contracts";
import { BOT_COLOR_LIST, BOT_COLORS } from "@ella/contracts";
import type { LogoAvatarActivity } from "@ella/core";
import {
  avatarPresence,
  DEFAULT_BOT_AVATAR_COLOR,
  fixedBotLook,
  isRunWorking,
  ORGANIC_LOGO_COLOR,
  ORGANIC_LOGO_IDENTITY,
  resolvePersonaColorDef,
  SHIPPED_BOT_AVATAR_EYES,
  SHIPPED_BOT_AVATAR_SHAPE_KEYS,
  SHIPPED_BOT_AVATAR_SHAPES,
  SHIPPED_BOT_AVATAR_VIEWBOX,
  shippedBotAvatarShapePath,
} from "@ella/core";
import { botEyeColor } from "@ella/ui-tokens";
import type { ReactNode } from "react";
import { memo, useMemo } from "react";
import {
  AvatarPresenceOverlay,
  useAvatarCueMotion,
  useAvatarPresenceNow,
} from "./avatar-presence.js";
import { EASE_IN_OUT, EASE_OUT, SPRING_LAYOUT } from "./beui/ease.js";
import { beuiMotion, useReducedMotion } from "./beui/motion.js";
import { useBotAvatarLastActiveAt } from "./bot-avatar-activity.js";
import { Button } from "./components/ui/button.js";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { cn } from "./lib/utils.js";
import { BarEyes, eyeFill, OrganicAvatar } from "./organic-avatar.js";
import "./styles.css";

export type { BotColorDef };
export { BOT_COLOR_LIST, BOT_COLORS, DEFAULT_BOT_AVATAR_COLOR, resolvePersonaColorDef };

export const BOT_SHAPES = SHIPPED_BOT_AVATAR_SHAPES;
export const SHIPPED_SHAPE_KEYS = SHIPPED_BOT_AVATAR_SHAPE_KEYS;
const VIEWBOX = SHIPPED_BOT_AVATAR_VIEWBOX;

export const BOT_MASCOT_SHAPES = SHIPPED_SHAPE_KEYS.map(
  (k) => BOT_SHAPES[k] ?? FALLBACK_SHAPE_PATH,
);

const FALLBACK_SHAPE_PATH = BOT_SHAPES.hex ?? "";

export function parseBotAvatar(
  rawColor: string,
  _identity?: string,
): {
  color: string;
  shapeIndex?: number;
  isImage: boolean;
  imageUrl?: string;
} {
  if (!rawColor) return { color: "#F97316", isImage: false };
  // Only data: image URLs are rendered. Arbitrary http(s)/blob values in `color`
  // must not become <img src> (SSRF / tracking when other members view the bot).
  if (rawColor.startsWith("data:image/")) {
    return { color: "#F97316", isImage: true, imageUrl: rawColor };
  }
  if (rawColor.includes("::shape_")) {
    const parts = rawColor.split("::shape_");
    const rawShapeIdx = parts[1] ?? "0";
    const parsedShapeIdx = /^\d+$/.test(rawShapeIdx) ? Number(rawShapeIdx) : 0;
    const shapeIdx = Number.isSafeInteger(parsedShapeIdx) ? parsedShapeIdx : 0;
    return {
      color: parts[0] || "#F97316",
      shapeIndex: shapeIdx % SHIPPED_SHAPE_KEYS.length,
      isImage: false,
    };
  }
  return { color: rawColor, isImage: false };
}

const AVATAR_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function defaultBotAvatarValue(rawColor: string): string {
  const parsed = parseBotAvatar(rawColor);
  if (rawColor && !parsed.isImage && AVATAR_HEX.test(parsed.color)) return parsed.color;
  return DEFAULT_BOT_AVATAR_COLOR;
}

export interface BotAvatarProps {
  color: string;
  avatarSet?: BotAvatarSet;
  activity?: LogoAvatarActivity;
  size?: number;
  status?: string;
  identity?: string;
  /** When the bot last did anything; a long-resting bot sleeps. */
  lastActiveAt?: number | null;
  className?: string;
}

function BotAvatarFrame({
  presence,
  color,
  className,
  style,
  children,
}: {
  presence: string | undefined;
  color?: string;
  className?: string;
  style: { width: number; height: number };
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const { ref, running } = useAvatarCueMotion<HTMLDivElement>();
  const failed = presence === "failed";
  return (
    <beuiMotion.div
      ref={ref}
      className={cn("ella-bot-avatar relative inline-flex shrink-0 select-none", className)}
      data-working={isRunWorking(presence)}
      data-presence={presence}
      data-color={color}
      data-paused={!running}
      style={style}
      initial={false}
      animate={
        failed && running && !reduce
          ? { rotate: [0, -7, 6, -5, 3, -1.5, 0], x: [0, -1, 1, 0, 0, 0, 0] }
          : { rotate: 0, x: 0 }
      }
      transition={
        failed && running && !reduce ? { duration: 0.9, ease: EASE_OUT } : { duration: 0 }
      }
    >
      {children}
    </beuiMotion.div>
  );
}

export const BotAvatar = memo(function BotAvatar({
  color,
  size = 36,
  status,
  identity = "",
  lastActiveAt,
  className,
}: BotAvatarProps) {
  const isWorking = isRunWorking(status);
  const reduce = useReducedMotion();
  const shapeMotion = useAvatarMotionVisibility(size >= 24);

  const look = useMemo(() => fixedBotLook(color, identity), [color, identity]);
  const lastSeen = useBotAvatarLastActiveAt(identity, Boolean(identity) && lastActiveAt == null);
  const activeAt = lastActiveAt ?? lastSeen;
  const presenceNow = useAvatarPresenceNow(activeAt != null);
  const presence = avatarPresence({ status, lastActiveAt: activeAt, now: presenceNow });

  return (
    <BotAvatarFrame
      presence={status}
      color={look.color}
      className={cn("items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <beuiMotion.svg
        ref={shapeMotion.ref}
        viewBox={VIEWBOX}
        aria-hidden="true"
        className="ella-shape-avatar overflow-visible"
        data-avatar-motion={size >= 24}
        data-paused={!shapeMotion.visible || shapeMotion.reducedMotion}
        initial={false}
        animate={
          size < 24 || shapeMotion.reducedMotion || !shapeMotion.visible
            ? { scale: 1 }
            : isWorking
              ? { scale: [1, 1.04, 1] }
              : { scale: 1 }
        }
        whileHover={!reduce && !isWorking && shapeMotion.visible ? { scale: 1.03 } : undefined}
        transition={
          isWorking && !reduce && shapeMotion.visible
            ? { duration: 1.2, ease: EASE_IN_OUT, repeat: Infinity }
            : SPRING_LAYOUT
        }
        // Inline size so a parent's icon sizing (Button sizes bare SVGs) cannot shrink it.
        style={{
          width: size,
          height: size,
          filter: isWorking
            ? `drop-shadow(0 0 8px ${look.color}) drop-shadow(0 0 2px #ffffff)`
            : "drop-shadow(0 2px 4px rgba(0,0,0,0.45))",
        }}
      >
        <g>
          <path d={shippedBotAvatarShapePath(look.shapeIndex)} fill={look.color} />
          <beuiMotion.g
            className={cn("bot-character-eyes", eyeFill(look.color))}
            style={{ transformOrigin: "center", transformBox: "fill-box" }}
            initial={false}
            animate={{ scaleY: presence === "asleep" ? 0.08 : 1 }}
            transition={reduce ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT }}
          >
            <BarEyes eyes={SHIPPED_BOT_AVATAR_EYES} />
          </beuiMotion.g>
        </g>
      </beuiMotion.svg>
      <AvatarPresenceOverlay presence={presence} color={look.color} size={size} />
    </BotAvatarFrame>
  );
});

export function BotShapePreview({
  shapeIndex,
  identity,
  label,
  color,
  selected,
  onClick,
}: {
  /** An Avatar Studio shape; omit it to draw the organic body `identity` gets. */
  shapeIndex?: number;
  identity?: string;
  label?: string;
  color: string;
  selected?: boolean;
  onClick?: () => void;
}) {
  const key =
    shapeIndex === undefined
      ? undefined
      : (SHIPPED_SHAPE_KEYS[shapeIndex % SHIPPED_SHAPE_KEYS.length] ?? "hex");
  const colorDef = resolvePersonaColorDef("preview", color);

  return (
    <Button
      variant="ghost"
      size="icon-lg"
      hoverScale={1.05}
      pressScale={0.95}
      onClick={onClick}
      aria-label={label ?? key}
      aria-pressed={selected ?? false}
      className={cn(
        "relative rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
        selected
          ? "ring-2 ring-primary ring-offset-2 ring-offset-popover bg-white/10"
          : "hover:bg-white/5",
      )}
    >
      {shapeIndex === undefined ? (
        <BotAvatar color={color} identity={identity} size={32} />
      ) : (
        <svg viewBox={VIEWBOX} className="size-8 overflow-visible" aria-hidden="true">
          <path d={shippedBotAvatarShapePath(shapeIndex)} fill={colorDef.hex} />
          <g className={eyeFill(colorDef.hex)}>
            <BarEyes eyes={SHIPPED_BOT_AVATAR_EYES} />
          </g>
        </svg>
      )}
    </Button>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <OrganicAvatar
        color={ORGANIC_LOGO_COLOR}
        identity={ORGANIC_LOGO_IDENTITY}
        eyeColor={botEyeColor}
        size={44}
      />
      {/* off-scale: wordmark sized to the 44px logo mark */}
      <span className="font-[Aeonik,ui-sans-serif] text-[28px] tracking-tight text-foreground">
        Ella
      </span>
    </div>
  );
}
