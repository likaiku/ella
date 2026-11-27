import { animate, isDragActive, useMotionValue, useReducedMotionConfig } from "motion/react";
import type { ComponentPropsWithRef } from "react";
import { useEffect, useRef } from "react";
import { cn } from "../lib/utils.js";
import { SPRING_PRESS } from "./ease.js";
import { beuiMotion } from "./motion.js";

export type BeuiCardVariant = "outlined" | "muted";
export type BeuiCardSize = "default" | "compact";

/** Spread on the single control that owns a card to give it the card's hit area. */
export const BEUI_CARD_TARGET_CLASS = "after:absolute after:inset-0";

export interface BeuiCardProps extends ComponentPropsWithRef<"div"> {
  variant?: BeuiCardVariant;
  size?: BeuiCardSize;
  /** Visual feedback only; a control inside the card owns focus and activation. */
  interactive?: boolean;
  /** Visual state only; the control inside the card owns selection semantics. */
  selected?: boolean;
}

/** BEUI interactive surface, retained verbatim in behavior and adapted for Ella tokens. */
export function BeuiCard({
  variant = "outlined",
  size = "default",
  interactive = false,
  selected = false,
  className,
  children,
  style,
  onPointerDown,
  ...props
}: BeuiCardProps) {
  const reduce = useReducedMotionConfig() ?? false;
  // Motion's whileTap adds an unnamed tab stop. Drive the scale ourselves so
  // the real control inside the card remains the only keyboard target.
  const scale = useMotionValue(1);
  const releaseRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!interactive) return;
    return () => releaseRef.current?.();
  }, [interactive]);

  const press = (event: React.PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    if (!interactive || reduce || releaseRef.current) return;
    if (!event.isPrimary || event.button !== 0 || isDragActive()) return;

    const captureOptions = { capture: true };
    const release = () => {
      window.removeEventListener("pointerup", release, captureOptions);
      window.removeEventListener("pointercancel", release, captureOptions);
      window.removeEventListener("pointermove", releaseOnDrag);
      releaseRef.current = null;
      animate(scale, 1, SPRING_PRESS);
    };
    const releaseOnDrag = () => {
      if (isDragActive()) release();
    };
    window.addEventListener("pointerup", release, captureOptions);
    window.addEventListener("pointercancel", release, captureOptions);
    window.addEventListener("pointermove", releaseOnDrag);
    releaseRef.current = release;
    animate(scale, 0.985, SPRING_PRESS);
  };

  return (
    <beuiMotion.div
      {...props}
      onPointerDown={press}
      style={interactive ? { ...style, scale } : style}
      data-slot="card"
      data-selected={selected || undefined}
      className={cn(
        "relative flex flex-col rounded-2xl border text-card-foreground",
        "transition-[border-color,box-shadow,background-color] duration-200",
        variant === "outlined" ? "border-border bg-card" : "border-transparent bg-muted",
        size === "default" ? "gap-6 py-6" : "gap-4 py-4",
        interactive &&
          "cursor-pointer hover:border-border-strong has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-foreground",
        selected && "border-primary shadow-[0_0_0_1px_var(--primary)] hover:border-primary",
        className,
      )}
    >
      {children}
    </beuiMotion.div>
  );
}
