import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/utils.js";
import { EASE_IN_OUT, EASE_OUT, SPRING_LAYOUT, SPRING_PANEL, SPRING_SWAP } from "./ease.js";
import type { BeuiMotionProps } from "./motion.js";
import { beuiMotion, useBeuiReducedMotion } from "./motion.js";

/** BEUI-style opacity pulse, used when product status must remain readable. */
export function BeuiPulse({ className, children, ...props }: BeuiMotionProps<"span">) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.span
      data-beui="pulse"
      className={cn("inline-flex items-center", className)}
      animate={reduce ? { opacity: [1, 0.55, 1] } : { opacity: [1, 0.3, 1] }}
      transition={{ duration: 1.2, ease: EASE_IN_OUT, repeat: Infinity }}
      {...props}
    >
      {children}
    </beuiMotion.span>
  );
}

/** BEUI's opacity pulse on a block surface, used by loading placeholders. */
export function BeuiSkeletonPulse({ className, children, ...props }: BeuiMotionProps<"div">) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.div
      data-beui="pulse"
      className={cn(className)}
      animate={{ opacity: reduce ? [1, 0.65, 1] : [1, 0.35, 1] }}
      transition={{ duration: reduce ? 1.6 : 1.2, ease: EASE_IN_OUT, repeat: Infinity }}
      {...props}
    >
      {children}
    </beuiMotion.div>
  );
}

/** BEUI scroll-progress spring, normalized to a zero-to-one scale. */
export function BeuiProgressIndicator({
  progress,
  className,
  children,
  ...props
}: BeuiMotionProps<"div"> & { progress: number | null }) {
  const reduce = useBeuiReducedMotion();
  const determinate = progress !== null;
  return (
    <beuiMotion.div
      data-beui="progress"
      data-indeterminate={determinate ? undefined : ""}
      className={cn("h-full w-full origin-left bg-primary", className)}
      initial={false}
      animate={
        determinate ? { scaleX: progress } : { opacity: reduce ? [1, 0.55, 1] : [0.35, 0.8, 0.35] }
      }
      transition={
        determinate
          ? reduce
            ? { duration: 0 }
            : SPRING_LAYOUT
          : { duration: reduce ? 1.6 : 1.2, ease: EASE_IN_OUT, repeat: Infinity }
      }
      {...props}
    >
      {children}
    </beuiMotion.div>
  );
}

/** BEUI check-mark entrance with a path draw and spring. */
export function BeuiSuccessMark({ className, ...props }: BeuiMotionProps<"span">) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.span
      data-beui="success-mark"
      data-success-mark=""
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-success text-background",
        className,
      )}
      initial={reduce ? false : { scale: 0.3, opacity: 0 }}
      animate={reduce ? { opacity: 1 } : { scale: 1, opacity: 1 }}
      transition={reduce ? { duration: 0 } : SPRING_SWAP}
      {...props}
    >
      <motion.svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <motion.path
          d="M20 6L9 17l-5-5"
          initial={reduce ? false : { pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: reduce ? 0 : 0.3, ease: EASE_OUT, delay: reduce ? 0 : 0.12 }}
        />
      </motion.svg>
    </beuiMotion.span>
  );
}

/** BEUI's short upward reveal, with no transform in reduced motion. */
export function BeuiFadeUp({
  className,
  children,
  delay = 0.1,
  ...props
}: BeuiMotionProps<"span"> & { delay?: number }) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.span
      data-beui="fade-up"
      className={cn("inline-flex", className)}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0 : 0.35, ease: EASE_OUT, delay: reduce ? 0 : delay }}
      {...props}
    >
      {children}
    </beuiMotion.span>
  );
}

/** Shared entrance used by Base UI portal surfaces. */
export function BeuiSurface({
  className,
  children,
  side = "center",
  active = true,
  distance = 6,
  drawer = false,
  ...props
}: BeuiMotionProps<"div"> & {
  side?: "top" | "bottom" | "left" | "right" | "center" | "inline-start" | "inline-end";
  active?: boolean;
  distance?: number;
  drawer?: boolean;
}) {
  const reduce = useBeuiReducedMotion();
  const offset = reduce
    ? 0
    : drawer
      ? side === "bottom"
        ? "calc(100% + 16px)"
        : side === "top"
          ? "calc(-100% - 16px)"
          : side === "right" || side === "inline-end"
            ? "calc(100% + 16px)"
            : side === "left" || side === "inline-start"
              ? "calc(-100% - 16px)"
              : 0
      : side === "top"
        ? -distance
        : side === "bottom"
          ? distance
          : side === "left" || side === "inline-start"
            ? -distance
            : side === "right" || side === "inline-end"
              ? distance
              : 0;
  const axis =
    side === "left" || side === "right" || side === "inline-start" || side === "inline-end"
      ? "x"
      : "y";
  return (
    <beuiMotion.div
      data-beui="surface"
      className={className}
      initial={{ opacity: 0, [axis]: offset, scale: reduce ? 1 : 0.98 }}
      animate={
        active
          ? { opacity: 1, [axis]: 0, scale: 1 }
          : { opacity: 0, [axis]: offset, scale: reduce ? 1 : 0.98 }
      }
      transition={reduce ? { duration: 0 } : SPRING_PANEL}
      {...props}
    >
      {children}
    </beuiMotion.div>
  );
}

/** BEUI fold reveal. Base UI continues to own height measurement and hiddenUntilFound. */
export function BeuiCollapsiblePanel({
  open,
  className,
  style,
  children,
  ...props
}: BeuiMotionProps<"div"> & { open: boolean }) {
  const reduce = useBeuiReducedMotion();
  const innerRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const node = innerRef.current;
    if (!node) return;
    const measure = () => setHeight(node.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <beuiMotion.div
      {...props}
      data-beui="collapsible-panel"
      className={cn("overflow-clip [overflow-clip-margin:4px]", className)}
      style={{ ...style, height: open ? height || "auto" : 1, originY: 0 }}
      initial={false}
      layout={!reduce}
      transition={{ layout: SPRING_LAYOUT }}
    >
      <beuiMotion.div
        ref={innerRef}
        data-beui="fold"
        data-open={open}
        className="flow-root"
        style={{ originY: 0 }}
        initial={false}
        layout={!reduce}
        animate={{ opacity: open ? 1 : 0 }}
        transition={{
          opacity: { duration: reduce ? 0 : open ? 0.18 : 0.12, ease: EASE_OUT },
          layout: SPRING_LAYOUT,
        }}
      >
        {children}
      </beuiMotion.div>
    </beuiMotion.div>
  );
}

/** BEUI's spring-rotated disclosure indicator. */
export function BeuiCollapsibleIndicator({
  open,
  className,
  children,
  ...props
}: BeuiMotionProps<"span"> & { open: boolean }) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.span
      {...props}
      data-beui="indicator"
      aria-hidden="true"
      initial={false}
      animate={{ rotate: open ? 180 : 0 }}
      transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
      className={className}
    >
      {children}
    </beuiMotion.span>
  );
}

export function BeuiFade({
  className,
  children,
  active = true,
  ...props
}: BeuiMotionProps<"div"> & { children?: ReactNode; active?: boolean }) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.div
      data-beui="fade"
      className={className}
      initial={{ opacity: 0 }}
      animate={{ opacity: active ? 1 : 0 }}
      transition={{ duration: reduce ? 0 : 0.2, ease: EASE_OUT }}
      {...props}
    >
      {children}
    </beuiMotion.div>
  );
}

/**
 * BEUI's opacity duration for visibility already chosen by responsive CSS, such as a message rail
 * revealed by its parent's hover or focus state. The caller owns the visibility classes; this
 * primitive owns the transition and its reduced-motion behavior.
 */
export function BeuiVisibilityFade({
  className,
  children,
  style,
  ...props
}: BeuiMotionProps<"div"> & { children?: ReactNode }) {
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.div
      {...props}
      data-beui="visibility-fade"
      className={className}
      style={{
        ...style,
        transitionProperty: "opacity",
        transitionDuration: reduce ? "0s" : "0.2s",
      }}
    >
      {children}
    </beuiMotion.div>
  );
}
