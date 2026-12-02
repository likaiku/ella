// @vitest-environment jsdom

import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LineChart } from "./charts.js";
import { ColumnSeries, Columns } from "./dataviz/columns.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(element: ReactElement, { reduced = false, width = 300 } = {}) {
  let measuredWidth = width;
  const resizeObservers = new Set<ResizeObserverCallback>();
  const intersectionObservers = new Set<
    IntersectionObserver & { target: Element; callback: IntersectionObserverCallback }
  >();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {
        resizeObservers.add(callback);
      }
      observe(target: Element) {
        this.callback(
          [{ target, contentRect: { width: measuredWidth } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      disconnect() {
        resizeObservers.delete(this.callback);
      }
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      target!: Element;
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.target = target;
        intersectionObservers.add(
          this as unknown as IntersectionObserver & {
            target: Element;
            callback: IntersectionObserverCallback;
          },
        );
      }
      disconnect() {
        intersectionObservers.delete(
          this as unknown as IntersectionObserver & {
            target: Element;
            callback: IntersectionObserverCallback;
          },
        );
      }
      unobserve() {
        this.disconnect();
      }
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanups.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  const render = (next: ReactElement) => act(() => root.render(next));
  render(element);
  return {
    host,
    render,
    enter: () =>
      act(() => {
        for (const observer of [...intersectionObservers]) {
          observer.callback(
            [
              {
                target: observer.target,
                isIntersecting: true,
                intersectionRatio: 1,
              } as IntersectionObserverEntry,
            ],
            observer,
          );
        }
      }),
    resize: (next: number) =>
      act(() => {
        measuredWidth = next;
        for (const callback of resizeObservers) {
          callback([{ contentRect: { width: next } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      }),
  };
}

it("keeps line geometry clipped until the chart enters view, then reveals it through BEUI", async () => {
  const chart = mount(<LineChart points={[{ value: 10 }, { value: 20 }, { value: 30 }]} />);
  const clip = chart.host.querySelector<SVGRectElement>("clipPath rect")!;
  const line = chart.host.querySelector<SVGPathElement>("path.rk-line")!;
  const initialPath = line.getAttribute("d");
  expect(clip).not.toBeNull();
  expect(clip.style.transform).toContain("scaleX(0)");
  expect(line.style.strokeDashoffset).toBe("");

  chart.enter();
  await vi.waitFor(() => expect(clip.style.transform).not.toContain("scaleX(0)"));
  expect(line.getAttribute("d")).toBe(initialPath);
});

it("shows reduced-motion line charts in place without an entrance clip", () => {
  const chart = mount(<LineChart points={[{ value: 10 }, { value: 20 }]} />, { reduced: true });
  const clip = chart.host.querySelector<SVGRectElement>("clipPath rect")!;
  expect(clip).not.toBeNull();
  expect(clip.style.transform).not.toContain("scaleX(0)");
  expect(chart.host.querySelector<SVGPathElement>("path.rk-line")!.style.strokeDashoffset).toBe("");
});

it("reveals line data that arrives after the empty placeholder", async () => {
  const chart = mount(<LineChart points={[]} />);
  expect(chart.host.textContent).toBe("No data");
  chart.render(<LineChart points={[{ value: 10 }, { value: 20 }]} />);
  const clip = chart.host.querySelector<SVGRectElement>("clipPath rect")!;
  expect(clip.style.transform).toContain("scaleX(0)");
  chart.enter();
  await vi.waitFor(() => expect(clip.style.transform).not.toContain("scaleX(0)"));
});

it("springs line geometry when data changes and still leaves a gap for a missing value", async () => {
  const chart = mount(<LineChart points={[{ value: 10 }, { value: 20 }, { value: 30 }]} />);
  const line = chart.host.querySelector<SVGPathElement>("path.rk-line")!;
  const initialPath = line.getAttribute("d");

  chart.render(<LineChart points={[{ value: 10 }, { value: 25 }, { value: 30 }]} />);
  expect(line.getAttribute("d")).toBe(initialPath);
  await vi.waitFor(() => expect(line.getAttribute("d")).not.toBe(initialPath));

  chart.render(<LineChart points={[{ value: 10 }, { value: Number.NaN }, { value: 30 }]} />);
  await vi.waitFor(() => expect(line.getAttribute("d")?.match(/M/g)).toHaveLength(2));
});

it("grows columns from the baseline after entering view", async () => {
  const chart = mount(
    <Columns
      points={[
        { label: "A", value: 5 },
        { label: "B", value: 10 },
      ]}
    />,
  );
  const bars = chart.host.querySelectorAll<SVGRectElement>("rect.rk-column");
  const caps = chart.host.querySelectorAll<SVGRectElement>("rect.rk-column-cap");
  expect(bars).toHaveLength(2);
  expect(bars[1]!.getAttribute("height")).toBe("1");
  expect(bars[1]!.getAttribute("y")).toBe("0");
  expect(bars[1]!.style.transform).toContain("scaleY(0.0001)");
  expect(caps[1]!.getAttribute("y")).toBe("0");
  expect(caps[1]!.style.transform).toContain("translateY(242px)");

  chart.enter();
  await vi.waitFor(() => expect(caps[1]!.style.transform).toContain("translateY(20px)"));
  expect(caps[0]!.style.transform).toContain("translateY(131px)");
});

it("updates column geometry without animation when reduced motion is requested", async () => {
  const chart = mount(<Columns points={[{ label: "A", value: 10 }]} />, { reduced: true });
  const bar = chart.host.querySelector<SVGRectElement>("rect.rk-column")!;
  const cap = chart.host.querySelector<SVGRectElement>("rect.rk-column-cap")!;
  expect(cap).not.toBeNull();
  expect(cap.style.transform).toContain("translateY(20px)");
  expect(bar.style.transform).toContain("scaleY(216)");

  chart.render(
    <Columns
      points={[
        { label: "A", value: 5 },
        { label: "B", value: 10 },
      ]}
    />,
  );
  const caps = chart.host.querySelectorAll<SVGRectElement>("rect.rk-column-cap");
  await vi.waitFor(() => {
    expect(caps[0]!.style.transform).toContain("translateY(131px)");
    expect(caps[1]!.style.transform).toContain("translateY(20px)");
  });
});

it("springs column layout after a responsive resize", async () => {
  const chart = mount(
    <Columns
      points={[
        { label: "A", value: 5 },
        { label: "B", value: 10 },
      ]}
    />,
  );
  const group = chart.host.querySelectorAll<SVGGElement>("svg > g")[1]!;
  expect(group).toBeDefined();
  const initialTransform = group.style.transform;
  expect(initialTransform).not.toBe("");

  chart.resize(600);
  expect(group.style.transform).toBe(initialTransform);
  await vi.waitFor(() => expect(group.style.transform).not.toBe(initialTransform));
});

it("uses the same baseline geometry for grouped and stacked series without changing their description", () => {
  const chart = mount(
    <ColumnSeries
      stacked
      labels={["Jan", "Feb"]}
      series={[
        { name: "Web", values: [20, 25] },
        { name: "iOS", values: [10, 26] },
      ]}
    />,
    { reduced: true },
  );
  expect(chart.host.querySelectorAll("rect.rk-column")).toHaveLength(4);
  expect(chart.host.querySelector("svg title")!.textContent).toContain("Jan: Web 20, iOS 10");
  expect(chart.host.querySelector("svg title")!.textContent).toContain("Feb: Web 25, iOS 26");
});
