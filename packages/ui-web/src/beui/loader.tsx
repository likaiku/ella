import { motion } from "motion/react";
import { forwardRef } from "react";
import { cn } from "../lib/utils.js";
import { EASE_IN_OUT } from "./ease.js";
import type { BeuiMotionProps } from "./motion.js";
import { beuiMotion, useBeuiReducedMotion } from "./motion.js";

const REDUCED = {
  animate: { opacity: [1, 0.4, 1] },
  transition: { duration: 1.4, ease: EASE_IN_OUT, repeat: Infinity },
};

/** BEUI's circle-plus-arc SVG spinner. */
export const BeuiLoaderSpinner = forwardRef<
  SVGSVGElement,
  Omit<BeuiMotionProps<"svg">, "speed"> & { size?: number; speed?: number }
>(function BeuiLoaderSpinner({ className, size = 16, speed = 1, ...props }, ref) {
  const numericSize = size;
  const stroke = Math.max(2, numericSize * 0.09);
  const radius = (numericSize - stroke) / 2;
  const reduce = useBeuiReducedMotion();
  return (
    <beuiMotion.svg
      ref={ref}
      width={numericSize}
      height={numericSize}
      viewBox={`0 0 ${numericSize} ${numericSize}`}
      aria-hidden="true"
      className={cn("shrink-0", className)}
      animate={reduce ? REDUCED.animate : { rotate: 360 }}
      transition={
        reduce ? REDUCED.transition : { duration: speed, ease: "linear", repeat: Infinity }
      }
      {...props}
    >
      <circle
        cx={numericSize / 2}
        cy={numericSize / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.2}
        strokeWidth={stroke}
      />
      <path
        d={`M ${numericSize / 2} ${numericSize / 2 - radius} A ${radius} ${radius} 0 0 1 ${numericSize / 2 + radius} ${numericSize / 2}`}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
        strokeLinecap="round"
      />
    </beuiMotion.svg>
  );
});

/** BEUI's nine-cell diagonal loader. It uses Motion only, never a timer. */
export function BeuiLoaderDotMatrix({
  size = 14,
  speed = 0.65,
  className,
}: {
  size?: number;
  speed?: number;
  className?: string;
}) {
  const reduce = useBeuiReducedMotion();
  const n = 3;
  const gap = size * 0.14;
  const dot = (size - gap * (n - 1)) / n;
  return (
    <span
      data-loader="dot-matrix"
      aria-hidden="true"
      className={cn("grid shrink-0", className)}
      style={{ gap, gridTemplateColumns: `repeat(${n}, ${dot}px)` }}
    >
      {Array.from({ length: n * n }, (_, index) => {
        const x = index % n;
        const y = Math.floor(index / n);
        return (
          <motion.span
            key={index}
            data-loader-cell=""
            className="rounded-full bg-current"
            style={{ width: dot, height: dot }}
            animate={
              reduce ? { opacity: [0.3, 1, 0.3] } : { opacity: [0.2, 1, 0.2], scale: [0.7, 1, 0.7] }
            }
            transition={{
              duration: speed,
              ease: EASE_IN_OUT,
              repeat: Infinity,
              delay: ((x + y) / (2 * (n - 1))) * speed,
            }}
          />
        );
      })}
    </span>
  );
}
