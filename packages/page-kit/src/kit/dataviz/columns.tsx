import type { ReactNode } from "react";
import { useId } from "react";
import {
  BeuiColumn,
  BeuiColumnGroup,
  BeuiColumnValue,
  useBeuiChartMotion,
} from "../chart-motion.js";
import { useWords } from "../labels.js";
import type { Formatter } from "./shared.js";
import {
  axisGutter,
  ChartTip,
  describe,
  finite,
  formatValue,
  PLOT,
  SeriesLegend,
  seriesColor,
  text,
  textWidth,
  thinLabels,
  useActive,
  useWidth,
  ValueGrid,
  valueScale,
} from "./shared.js";
import { EmptyChart } from "./status.js";

type ColumnPoint = { label?: ReactNode; value: number; display?: ReactNode };

/** Vertical columns with their value on top; the largest is inked and the rest recede. */
export function Columns({
  points = [],
  emphasis,
}: {
  points?: ColumnPoint[];
  emphasis?: number | "none";
}) {
  const words = useWords();
  const { ref, width } = useWidth(560);
  const motion = useBeuiChartMotion(ref);
  const clipId = useId();
  const shown = (Array.isArray(points) ? points : []).filter((point) => finite(point?.value));
  const count = Math.max(1, shown.length);
  // Dense plots must leave enough room for each column and its matching pointer slot.
  const gap = Math.min(8, width / (2 * count));
  const slot = (width - gap * (count - 1)) / count;
  const hover = useActive(shown.length, (x) =>
    shown.length && width > 0
      ? Math.min(shown.length - 1, Math.max(0, Math.floor(x / (slot + gap))))
      : null,
  );
  if (shown.length === 0)
    return (
      <div ref={motion.ref}>
        <EmptyChart />
      </div>
    );
  const values = shown.map((point) => point.value);
  const max = Math.max(0, ...values);
  const chosen = emphasis === undefined ? values.indexOf(max) : emphasis;
  const column = Math.min(slot, Math.max(2, Math.min(28, slot * 0.7)));
  const baseline = PLOT.height - PLOT.bottom;
  const tallest = baseline - 20;
  const labelWidth = Math.max(...shown.map((point) => textWidth(text(point.label)) + 6));
  const labelled = new Set(thinLabels(shown.length, width, Math.max(labelWidth, slot), 40));
  const valueRoom = slot >= Math.max(...shown.map((p) => textWidth(text(p.display ?? p.value))));
  const center = (index: number) => index * (slot + gap) + slot / 2;
  const heightOf = (v: number) => (max > 0 && v > 0 ? (v / max) * tallest : 0);
  const active = hover.active;
  return (
    <div className="rk-chart rk-frame" ref={motion.ref}>
      <div className="rk-plot">
        <svg
          role="img"
          className="rk-focus-ring"
          width={width}
          height={PLOT.height}
          viewBox={`0 0 ${width} ${PLOT.height}`}
          {...hover.props}
        >
          <title>
            {describe(
              shown.map((point) => `${text(point.label)}: ${text(point.display ?? point.value)}`),
            )}
          </title>
          <defs>
            <clipPath id={clipId}>
              <rect x={0} y={-16} width={width} height={baseline + 16} />
            </clipPath>
          </defs>
          {max === 0 && values.every((value) => value === 0) ? (
            // Nothing rises, so the baseline and a note keep the chart from reading as broken.
            <>
              <line className="rk-grid-line" x1={0} x2={width} y1={baseline} y2={baseline} />
              <text className="rk-column-value" x={width / 2} y={baseline / 2} textAnchor="middle">
                {words.t("allZero")}
              </text>
            </>
          ) : null}
          {shown.map((point, index) => {
            const inked = chosen === "none" || chosen === index;
            const height = heightOf(point.value);
            const top = baseline - height;
            const delay = motion.entering ? Math.min(index * 0.035, 0.4) : 0;
            return (
              <BeuiColumnGroup
                key={index}
                x={center(index)}
                dimmed={active !== null && active !== index}
                reduced={motion.reduced}
                clipPath={clipId}
                emphasis={inked}
              >
                <BeuiColumn
                  x={-column / 2}
                  width={column}
                  top={top}
                  bottom={baseline}
                  baseline={baseline}
                  radius={6}
                  color={inked ? "var(--rk-c1)" : "var(--rk-rest)"}
                  revealed={motion.revealed}
                  reduced={motion.reduced}
                  delay={delay}
                  shown={height > 0}
                />
                {valueRoom || inked ? (
                  <BeuiColumnValue
                    top={top}
                    baseline={baseline}
                    revealed={motion.revealed}
                    reduced={motion.reduced}
                    delay={delay}
                  >
                    {point.display ?? point.value}
                  </BeuiColumnValue>
                ) : null}
                {labelled.has(index) ? (
                  <text
                    className="rk-tick rk-column-label"
                    x={0}
                    y={PLOT.height - 4}
                    textAnchor="middle"
                  >
                    {point.label}
                  </text>
                ) : null}
              </BeuiColumnGroup>
            );
          })}
        </svg>
        <ChartTip
          width={width}
          tip={
            active === null
              ? null
              : {
                  x: center(active),
                  y: baseline - heightOf(shown[active]!.value) - 4,
                  title: shown[active]!.label,
                  rows: [
                    {
                      value:
                        shown[active]!.display ??
                        formatValue(shown[active]!.value, undefined, undefined, words),
                    },
                  ],
                }
          }
        />
      </div>
    </div>
  );
}

export type Series = { name: ReactNode; values: number[] };

/** Several series per label, side by side or stacked, with an optional reference line. */
export function ColumnSeries({
  labels = [],
  series = [],
  stacked = false,
  ceiling,
  unit,
  format,
  reference,
  legend = true,
}: {
  labels?: ReactNode[];
  series?: Series[];
  stacked?: boolean;
  ceiling?: number;
  unit?: string;
  format?: Formatter;
  reference?: { value: number; label?: ReactNode };
  legend?: boolean;
}) {
  const words = useWords();
  const { ref, width } = useWidth(560);
  const motion = useBeuiChartMotion(ref);
  const clipId = useId();
  const rows = (Array.isArray(series) ? series : []).filter(
    (item) => item && Array.isArray(item.values),
  );
  const names = Array.isArray(labels) ? labels : [];
  const count = Math.max(names.length, ...rows.map((item) => item.values.length), 0);
  const value = (item: Series, index: number) => {
    const v = item.values[index];
    return finite(v) && v > 0 ? v : 0;
  };
  const totals = Array.from({ length: count }, (_, index) =>
    stacked
      ? rows.reduce((sum, item) => sum + value(item, index), 0)
      : Math.max(0, ...rows.map((item) => value(item, index))),
  );
  const referenceValue = reference && finite(reference.value) ? reference.value : undefined;
  const scale = valueScale(
    [...totals, ...(referenceValue === undefined ? [] : [referenceValue])],
    0,
    ceiling,
  );
  const label = (tick: number) => formatValue(tick, unit, format, words);
  const left = axisGutter(scale.ticks.map(label));
  // The reference label sits above its line, so a long one never squeezes the columns.
  const right = width - PLOT.right;
  const slot = (right - left) / Math.max(1, count);
  const hover = useActive(count, (x) =>
    x < left || x > right ? null : Math.min(count - 1, Math.floor((x - left) / slot)),
  );
  if (rows.length === 0 || count === 0 || !totals.some((total) => total > 0))
    return (
      <div ref={motion.ref}>
        <EmptyChart />
      </div>
    );
  const top = PLOT.top;
  const baseline = PLOT.height - PLOT.bottom;
  const y = (v: number) =>
    baseline -
    ((Math.min(scale.high, Math.max(scale.low, v)) - scale.low) / (scale.high - scale.low)) *
      (baseline - top);
  // The gap narrows with the slot, so many labels never leave a column less than nothing.
  const gap = Math.min(2, (slot * 0.62) / (4 * rows.length));
  const group = stacked
    ? Math.min(28, slot * 0.62)
    : Math.min(slot * 0.62, rows.length * 28 + (rows.length - 1) * gap);
  const bar = stacked ? group : (group - gap * (rows.length - 1)) / rows.length;
  const labelWidth = Math.max(...names.map((name) => textWidth(text(name)) + 8), 1);
  const labelled = new Set(thinLabels(count, right - left, Math.max(labelWidth, slot), 40));
  const active = hover.active;
  const description = describe(
    Array.from(
      { length: count },
      (_, index) =>
        `${text(names[index])}: ${rows.map((item) => `${text(item.name)} ${label(value(item, index))}`).join(", ")}`,
    ),
  );
  return (
    <div className="rk-chart rk-frame" ref={motion.ref}>
      {legend !== false && rows.length > 1 ? (
        <SeriesLegend
          items={rows.map((item, index) => ({
            name: item.name,
            color: seriesColor(index),
            mark: stacked ? "dot" : "line",
          }))}
        />
      ) : null}
      <div className="rk-plot">
        <svg
          role="img"
          className="rk-focus-ring"
          width={width}
          height={PLOT.height}
          viewBox={`0 0 ${width} ${PLOT.height}`}
          {...hover.props}
        >
          <title>{description}</title>
          <defs>
            <clipPath id={clipId}>
              <rect x={0} y={-16} width={width} height={baseline + 16} />
            </clipPath>
          </defs>
          <ValueGrid ticks={scale.ticks} y={y} left={left} right={right} label={label} />
          {Array.from({ length: count }, (_, index) => {
            const start = -(group / 2);
            const topSeries = stacked
              ? rows.reduce(
                  (top, item, seriesIndex) => (value(item, index) > 0 ? seriesIndex : top),
                  -1,
                )
              : -1;
            let sum = 0;
            const delay = motion.entering ? Math.min(index * 0.035, 0.4) : 0;
            return (
              <BeuiColumnGroup
                key={index}
                x={left + index * slot + slot / 2}
                dimmed={active !== null && active !== index}
                reduced={motion.reduced}
                clipPath={clipId}
              >
                {rows.map((item, seriesIndex) => {
                  const v = value(item, index);
                  let top = baseline;
                  let bottom = baseline;
                  let x = start + seriesIndex * (bar + gap);
                  let radius = 6;
                  if (stacked) {
                    bottom = y(sum) - (sum > 0 ? gap : 0);
                    sum += v;
                    top = y(sum);
                    x = start;
                    radius = seriesIndex === topSeries ? 2 : 0;
                  } else {
                    top = y(v);
                  }
                  const shown = v > 0 && (!stacked || bottom - top >= 0.5);
                  return (
                    <BeuiColumn
                      key={seriesIndex}
                      x={x}
                      width={bar}
                      top={top}
                      bottom={bottom}
                      baseline={baseline}
                      radius={radius}
                      color={seriesColor(seriesIndex)}
                      revealed={motion.revealed}
                      reduced={motion.reduced}
                      delay={delay}
                      shown={shown}
                    />
                  );
                })}
                {labelled.has(index) ? (
                  <text className="rk-tick" x={0} y={PLOT.height - 4} textAnchor="middle">
                    {names[index]}
                  </text>
                ) : null}
              </BeuiColumnGroup>
            );
          })}
          {referenceValue !== undefined ? (
            <ReferenceLine
              y={y(referenceValue)}
              left={left}
              right={right}
              end={right}
              label={reference?.label}
              above
            />
          ) : null}
        </svg>
        <ChartTip
          width={width}
          tip={
            active === null
              ? null
              : {
                  x: left + active * slot + slot / 2,
                  y: y(totals[active]!) - 4,
                  title: names[active],
                  rows: [
                    ...rows.map((item, i) => ({
                      name: item.name,
                      value: label(value(item, active)),
                      color: seriesColor(i),
                    })),
                    ...(stacked && rows.length > 1
                      ? [{ name: words.t("total"), value: label(totals[active]!) }]
                      : []),
                  ],
                }
          }
        />
      </div>
    </div>
  );
}

/** A dashed level across the plot, named at its right end. */
export function ReferenceLine({
  y,
  left,
  right,
  end,
  label,
  above = false,
}: {
  y: number;
  left: number;
  right: number;
  end: number;
  label?: ReactNode;
  /** The label sits on the line's right end, above it, instead of in a gutter after it. */
  above?: boolean;
}) {
  return (
    <g className="rk-reference">
      <line x1={left} x2={right} y1={y} y2={y} className="rk-reference-line" />
      {label != null && label !== "" ? (
        <text
          className="rk-reference-label"
          x={end}
          y={above ? y - 6 : y}
          dy={above ? undefined : "0.35em"}
          textAnchor="end"
        >
          {label}
        </text>
      ) : null}
    </g>
  );
}

type StackedBar = { label: ReactNode; values: number[]; display?: ReactNode };

/** One horizontal bar per row, split into named segments, with the row total after it. */
export function StackedBars({
  series = [],
  bars = [],
}: {
  series?: ReactNode[];
  bars?: StackedBar[];
}) {
  const words = useWords();
  const names = Array.isArray(series) ? series : [];
  const rows = (Array.isArray(bars) ? bars : []).filter((bar) => bar && Array.isArray(bar.values));
  const parts = (bar: StackedBar) => bar.values.map((v) => (finite(v) && v > 0 ? v : 0));
  const totals = rows.map((bar) => parts(bar).reduce((sum, v) => sum + v, 0));
  const max = Math.max(0, ...totals);
  // Parts whose total overflows draw nothing rather than NaN widths.
  if (rows.length === 0 || max <= 0 || !finite(max)) return <EmptyChart />;
  return (
    <div className="rk-chart rk-frame">
      {names.length > 1 ? (
        <SeriesLegend
          small
          items={names.map((name, index) => ({ name, color: seriesColor(index) }))}
        />
      ) : null}
      <div
        className="rk-stacked"
        role="img"
        aria-label={describe(
          rows.map(
            (bar) =>
              `${text(bar.label)}: ${parts(bar)
                .map(
                  (v, i) => `${text(names[i]) || words.t("part", { n: i + 1 })} ${words.number(v)}`,
                )
                .join(", ")}`,
          ),
        )}
      >
        {rows.map((bar, index) => (
          <div className="rk-stacked-row" key={index}>
            <span className="rk-stacked-label">{bar.label}</span>
            <span className="rk-stacked-track">
              <span
                className="rk-stacked-bar"
                style={{ width: `calc((100% - 4.5rem) * ${(totals[index]! / max).toFixed(4)})` }}
              >
                {parts(bar).map((v, i) =>
                  v > 0 ? (
                    <span
                      key={i}
                      className="rk-stacked-part"
                      style={{ flexGrow: v, background: seriesColor(i) }}
                    />
                  ) : null,
                )}
              </span>
              <span className="rk-stacked-value">{bar.display ?? totals[index]}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
