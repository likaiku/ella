import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/utils.js";
import { BeuiButton } from "./button.js";
import { EASE_OUT, SPRING_LAYOUT, SPRING_SWITCH } from "./ease.js";
import { beuiMotion } from "./motion.js";

/** BEUI checkbox.tsx's SVG mark and path draw, without its replacement root. */
export function BeuiCheckMark({ indeterminate = false }: { indeterminate?: boolean }) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <AnimatePresence initial={false}>
      <motion.svg
        key={indeterminate ? "indeterminate" : "checked"}
        data-beui-checkmark=""
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        initial={reduce ? { opacity: 1 } : { opacity: 0, scale: 0.5 }}
        animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.5, filter: "blur(4px)" }}
        transition={reduce ? { duration: 0 } : { duration: 0.16, ease: EASE_OUT }}
      >
        <motion.path
          d={indeterminate ? "M6 12h12" : "M5 13l4 4L19 7"}
          initial={reduce ? { pathLength: 1 } : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{
            duration: reduce ? 0 : indeterminate ? 0.2 : 0.3,
            ease: EASE_OUT,
            delay: reduce ? 0 : 0.04,
          }}
        />
      </motion.svg>
    </AnimatePresence>
  );
}

/** BEUI switch.tsx's heavy thumb spring; Base UI still owns checked state. */
export function BeuiSwitchThumb({
  checked,
  size = "default",
  className,
  ...props
}: ComponentProps<typeof beuiMotion.span> & {
  checked: boolean;
  size?: "sm" | "default";
}) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <beuiMotion.span
      {...props}
      data-beui-switch-thumb=""
      className={cn("pointer-events-none block rounded-full bg-background ring-0", className)}
      initial={false}
      animate={{ x: checked ? (size === "sm" ? 10 : 14) : 0 }}
      transition={reduce ? { duration: 0 } : SPRING_SWITCH}
    />
  );
}

/** BEUI otp-input.tsx's blinking fake caret; the input still owns selection and editing. */
export function BeuiOtpCaret({
  className,
  style,
  ...props
}: ComponentProps<typeof beuiMotion.span>) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <beuiMotion.span
      {...props}
      data-beui-otp-caret=""
      aria-hidden="true"
      className={cn("pointer-events-none block h-4 w-px bg-foreground", className)}
      style={reduce ? { ...style, opacity: 1 } : style}
      initial={false}
      animate={reduce ? undefined : { opacity: [1, 1, 0, 0] }}
      transition={
        reduce ? undefined : { duration: 1, repeat: Number.POSITIVE_INFINITY, ease: "linear" }
      }
    />
  );
}

/** BEUI radio.tsx's shared-layout selection dot. */
export function BeuiRadioIndicator({
  layoutId,
  className,
  ...props
}: ComponentProps<typeof beuiMotion.span> & { layoutId: string }) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <beuiMotion.span
      {...props}
      data-beui-radio-indicator=""
      layoutId={layoutId}
      className={cn("block size-2 rounded-full bg-primary-foreground", className)}
      transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
    />
  );
}

/** BEUI tabs.tsx's shared-layout active pill, kept behind the tab's label. */
export function BeuiTabIndicator({
  layoutId,
  variant = "default",
  className,
}: {
  layoutId: string;
  variant?: "default" | "line";
  className?: string;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <beuiMotion.span
      data-beui-tabs-indicator=""
      layoutId={layoutId}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute bg-primary",
        variant === "line"
          ? "inset-x-0 bottom-[-5px] h-0.5 group-data-vertical/tabs:inset-x-auto group-data-vertical/tabs:-right-1 group-data-vertical/tabs:bottom-0 group-data-vertical/tabs:h-auto group-data-vertical/tabs:w-0.5"
          : "inset-0 rounded-md border border-input bg-background shadow-sm dark:bg-input/30",
        className,
      )}
      transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
    />
  );
}

export function BeuiTabSurface({
  active,
  layoutId,
  variant,
  className,
  children,
  ...props
}: ComponentProps<typeof BeuiButton> & {
  active: boolean;
  layoutId: string;
  variant: "default" | "line";
  children?: ReactNode;
}) {
  return (
    <BeuiButton {...props} data-beui="tab" pressScale={0.98} hoverScale={1} className={className}>
      {active ? <BeuiTabIndicator layoutId={layoutId} variant={variant} /> : null}
      <span className="relative z-10 inline-flex items-center gap-1.5">{children}</span>
    </BeuiButton>
  );
}

/** BEUI panel reveal; Base UI continues to own tab/panel IDs and hidden state. */
export function BeuiTabPanel({
  hidden,
  className,
  children,
  ...props
}: ComponentProps<typeof beuiMotion.div> & { hidden: boolean }) {
  const reduce = useReducedMotionConfig() ?? false;
  return (
    <beuiMotion.div
      {...props}
      data-beui="tab-panel"
      className={className}
      initial={false}
      animate={reduce || !hidden ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
      transition={{ duration: reduce ? 0 : 0.18, ease: EASE_OUT }}
    >
      {children}
    </beuiMotion.div>
  );
}
