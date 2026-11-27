import { motion, useReducedMotionConfig } from "motion/react";
import type { PointerEvent, ReactNode } from "react";
import { forwardRef, useCallback, useRef, useState } from "react";
import { cn } from "../lib/utils.js";
import { EASE_OUT, SPRING_PRESS } from "./ease.js";
import type { BeuiMotionProps } from "./motion.js";
import { beuiMotion } from "./motion.js";
import { useHoverCapable } from "./use-hover-capable.js";

export interface BeuiButtonProps extends Omit<BeuiMotionProps<"button">, "children"> {
  pressScale?: number;
  hoverScale?: number;
  ripple?: boolean;
  children?: ReactNode;
}

type Ripple = { id: number; x: number; y: number; size: number };

/** BEUI's canonical spring button. Ella's wrapper supplies its variants and sizes. */
export const BeuiButton = forwardRef<HTMLButtonElement, BeuiButtonProps>(function BeuiButton(
  {
    pressScale = 0.93,
    hoverScale = 1.02,
    ripple = false,
    className,
    children,
    onPointerDown,
    disabled,
    ...rest
  },
  ref,
) {
  const reduce = useReducedMotionConfig() ?? false;
  const canHover = useHoverCapable();
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const nextId = useRef(0);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      onPointerDown?.(event);
      if (!ripple || reduce || disabled || event.defaultPrevented) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 2;
      const id = nextId.current++;
      setRipples((previous) => [
        ...previous,
        {
          id,
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
          size,
        },
      ]);
    },
    [disabled, onPointerDown, reduce, ripple],
  );

  return (
    <beuiMotion.button
      ref={ref}
      type="button"
      data-slot="button"
      data-beui="button"
      disabled={disabled}
      whileTap={reduce || disabled ? undefined : { scale: pressScale }}
      whileHover={
        reduce || disabled || !canHover || hoverScale === 1 ? undefined : { scale: hoverScale }
      }
      transition={SPRING_PRESS}
      onPointerDown={handlePointerDown}
      className={cn(
        "inline-flex items-center justify-center font-medium select-none",
        "disabled:pointer-events-none disabled:opacity-50",
        ripple && "relative overflow-hidden",
        className,
      )}
      {...rest}
    >
      {ripple && !reduce ? (
        <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {ripples.map((item) => (
            <motion.span
              key={item.id}
              className="absolute rounded-full bg-current"
              style={{
                left: item.x,
                top: item.y,
                width: item.size,
                height: item.size,
                x: "-50%",
                y: "-50%",
              }}
              initial={{ scale: 0.05, opacity: 0.3 }}
              animate={{ scale: 1, opacity: 0 }}
              transition={{ duration: 1.6, ease: EASE_OUT }}
              onAnimationComplete={() =>
                setRipples((previous) => previous.filter((rippleItem) => rippleItem.id !== item.id))
              }
            />
          ))}
        </span>
      ) : null}
      {children}
    </beuiMotion.button>
  );
});
