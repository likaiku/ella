import type { MotionValue } from "motion/react";
import { useMotionTemplate, useScroll, useTransform } from "motion/react";
import type { ComponentPropsWithRef } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/utils.js";
import { beuiMotion } from "./motion.js";

const REVEAL_DISTANCE = 24;

export interface BeuiScrollFadeProps extends ComponentPropsWithRef<"div"> {
  /** Fully opaque mask width at each scroll edge, in pixels. */
  size?: number;
}

/**
 * BEUI's contained scroll-progress pattern, applied to an overflow mask.
 * The mask follows scroll position directly, so reduced motion keeps the affordance without animation.
 */
export function BeuiScrollFade({
  size = 40,
  className,
  children,
  style,
  ...props
}: BeuiScrollFadeProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ container: viewportRef, axis: "y" });
  const [scrollRange, setScrollRange] = useState(0);

  const measure = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const range = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    setScrollRange((current) => (current === range ? current : range));
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const observed = new Set<Element>();
    const resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(viewport);
    const syncChildren = () => {
      const children = new Set(viewport.children);
      for (const child of observed) {
        if (!children.has(child)) {
          resizeObserver.unobserve(child);
          observed.delete(child);
        }
      }
      for (const child of children) {
        if (!observed.has(child)) {
          resizeObserver.observe(child);
          observed.add(child);
        }
      }
      measure();
    };
    syncChildren();

    const mutationObserver = new MutationObserver(syncChildren);
    mutationObserver.observe(viewport, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [measure]);

  const revealProgress = scrollRange > 0 ? Math.min(1, REVEAL_DISTANCE / scrollRange) : 1;
  const topFade = useTransform(scrollYProgress, [0, revealProgress], [0, size]);
  const bottomFade = useTransform(scrollYProgress, [1 - revealProgress, 1], [size, 0]);
  const opaqueEnd = useTransform(bottomFade, (value) =>
    value === 0 ? "100%" : `calc(100% - ${value}px)`,
  );
  const maskImage = useMotionTemplate`linear-gradient(to bottom, transparent 0px, black ${topFade}px, black ${opaqueEnd}, transparent 100%)`;
  const scrollable = scrollRange > 0;
  const mask: MotionValue<string> | "none" = scrollable ? maskImage : "none";

  return (
    <beuiMotion.div
      {...props}
      ref={viewportRef}
      data-beui="scroll-fade"
      className={cn(className)}
      style={{
        ...style,
        maskImage: mask,
        WebkitMaskImage: mask,
      }}
    >
      {children}
    </beuiMotion.div>
  );
}
