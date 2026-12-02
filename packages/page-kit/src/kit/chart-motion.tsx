import { EASE_OUT, SPRING_LAYOUT } from "@ella/ui-web/beui/ease";
import { beuiAnimate, beuiMotion, useBeuiReducedMotion, useInView } from "@ella/ui-web/beui/motion";
import type { ReactNode, RefCallback } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const INSTANT = { duration: 0 } as const;
const NONE = 0.0001;

/** Compose the chart's measurement ref with BEUI's once-only, 30%-visible reveal. */
export function useBeuiChartMotion(measure: RefCallback<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node;
      measure(node);
    },
    [measure],
  );
  const reduced = useBeuiReducedMotion();
  const inView = useInView(ref, { once: true, amount: 0.3 });
  const revealed = inView || reduced;
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (revealed) setEntered(true);
  }, [revealed]);
  return { ref: setRef, reduced, revealed, entering: revealed && !entered };
}

/** The pinned BEUI line-chart reveal: a delayed, eased clip, never a dashed stroke. */
export function BeuiChartClip({
  id,
  width,
  height,
  revealed,
  reduced,
}: {
  id: string;
  width: number;
  height: number;
  revealed: boolean;
  reduced: boolean;
}) {
  return (
    <clipPath id={id}>
      <beuiMotion.rect
        x={0}
        y={-16}
        width={width}
        height={height + 32}
        style={{ originX: 0 }}
        initial={reduced ? false : { scaleX: 0 }}
        animate={{ scaleX: revealed ? 1 : 0 }}
        transition={
          reduced ? INSTANT : revealed ? { duration: 0.7, ease: EASE_OUT, delay: 0.12 } : INSTANT
        }
      />
    </clipPath>
  );
}

const PATH_NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
const PATH_COMMAND = /[MLHVCSQTAZ]/g;

function samePathShape(from: string, to: string) {
  return (
    from.match(PATH_COMMAND)?.join("") === to.match(PATH_COMMAND)?.join("") &&
    from.match(PATH_NUMBER)?.length === to.match(PATH_NUMBER)?.length
  );
}

function interpolatePath(from: string, to: string, progress: number) {
  const start = from.match(PATH_NUMBER)?.map(Number) ?? [];
  let index = 0;
  return to.replace(PATH_NUMBER, (token) => {
    const target = Number(token);
    const value = start[index++]! + (target - start[index - 1]!) * progress;
    return value.toFixed(1);
  });
}

/** SVG geometry springs with BEUI; a changed gap shape updates in place. */
export function BeuiChartPath({
  d,
  className,
  reduced,
  snapKey,
}: {
  d: string;
  className: string;
  reduced: boolean;
  snapKey: number;
}) {
  const path = useRef<SVGPathElement>(null);
  const initial = useRef(d);
  const current = useRef(d);
  const previousWidth = useRef(snapKey);
  useLayoutEffect(() => {
    const resized = previousWidth.current !== snapKey;
    previousWidth.current = snapKey;
    const from = current.current;
    if (from === d) return;
    if (reduced || resized || !samePathShape(from, d)) {
      current.current = d;
      path.current?.setAttribute("d", d);
      return;
    }
    const animation = beuiAnimate(0, 1, {
      ...SPRING_LAYOUT,
      onUpdate: (progress) => {
        const next = interpolatePath(from, d, progress);
        current.current = next;
        path.current?.setAttribute("d", next);
      },
      onComplete: () => {
        current.current = d;
        path.current?.setAttribute("d", d);
      },
    });
    return () => animation.stop();
  }, [d, reduced, snapKey]);
  return <beuiMotion.path ref={path} className={className} d={initial.current} />;
}

export function BeuiChartDot({
  x,
  y,
  r,
  className,
  reduced,
  snapKey,
}: {
  x: number;
  y: number;
  r: number;
  className: string;
  reduced: boolean;
  snapKey: number;
}) {
  const previousWidth = useRef(snapKey);
  const resized = previousWidth.current !== snapKey;
  previousWidth.current = snapKey;
  return (
    <beuiMotion.g
      initial={{ x, y }}
      animate={{ x, y }}
      transition={reduced || resized ? INSTANT : SPRING_LAYOUT}
    >
      <circle className={className} r={r} />
    </beuiMotion.g>
  );
}

/** A category slot glides on layout changes while inspection dimming remains a short fade. */
export function BeuiColumnGroup({
  x,
  dimmed,
  reduced,
  clipPath,
  emphasis,
  children,
}: {
  x: number;
  dimmed: boolean;
  reduced: boolean;
  clipPath: string;
  emphasis?: boolean;
  children: ReactNode;
}) {
  return (
    <beuiMotion.g
      data-emphasis={emphasis || undefined}
      clipPath={`url(#${clipPath})`}
      initial={{ x, opacity: dimmed ? 0.45 : 1 }}
      animate={{ x, opacity: dimmed ? 0.45 : 1 }}
      transition={
        reduced ? INSTANT : { ...SPRING_LAYOUT, opacity: { duration: 0.15, ease: EASE_OUT } }
      }
    >
      {children}
    </beuiMotion.g>
  );
}

/**
 * BEUI's unit body plus translating rounded cap. Scaling only the body keeps corners round;
 * before reveal both edges collapse to the baseline, including upper segments of a stack.
 */
export function BeuiColumn({
  x,
  width,
  top,
  bottom,
  baseline,
  radius,
  color,
  revealed,
  reduced,
  delay,
  shown = true,
}: {
  x: number;
  width: number;
  top: number;
  bottom: number;
  baseline: number;
  radius: number;
  color: string;
  revealed: boolean;
  reduced: boolean;
  delay: number;
  shown?: boolean;
}) {
  const r = Math.max(0, Math.min(radius, width / 2));
  const fromTop = revealed ? top : baseline;
  const fromBottom = revealed ? bottom : baseline;
  const bodyLength = Math.max(NONE, fromBottom - fromTop - r);
  const transition = reduced
    ? INSTANT
    : { ...SPRING_LAYOUT, delay, opacity: { duration: 0.15, ease: EASE_OUT } };
  return (
    <g style={{ fill: color }}>
      <beuiMotion.rect
        className="rk-column"
        x={x}
        y={0}
        width={width}
        height={1}
        style={{ originX: 0, originY: 0 }}
        initial={{ y: fromTop + r, scaleY: bodyLength, opacity: shown ? 1 : 0 }}
        animate={{ y: fromTop + r, scaleY: bodyLength, opacity: shown ? 1 : 0 }}
        transition={transition}
      />
      {r > 0 ? (
        <beuiMotion.rect
          className="rk-column-cap"
          x={x}
          y={0}
          width={width}
          height={r * 2}
          rx={r}
          initial={{ y: fromTop, opacity: shown ? 1 : 0 }}
          animate={{ y: fromTop, opacity: shown ? 1 : 0 }}
          transition={transition}
        />
      ) : null}
    </g>
  );
}

/** Value labels follow the animated top edge rather than jumping ahead of a growing bar. */
export function BeuiColumnValue({
  top,
  baseline,
  revealed,
  reduced,
  delay,
  children,
}: {
  top: number;
  baseline: number;
  revealed: boolean;
  reduced: boolean;
  delay: number;
  children: ReactNode;
}) {
  return (
    <beuiMotion.g
      initial={{ y: (revealed ? top : baseline) - 6 }}
      animate={{ y: (revealed ? top : baseline) - 6 }}
      transition={reduced ? INSTANT : { ...SPRING_LAYOUT, delay }}
    >
      <text className="rk-column-value" x={0} y={0} textAnchor="middle">
        {children}
      </text>
    </beuiMotion.g>
  );
}
