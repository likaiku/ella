// @vitest-environment jsdom

import type { ReactElement } from "react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LineChart } from "./charts.js";
import { Button, Checkbox, CONTROLS_CSS, Input, Select, Toggle } from "./controls.js";
import { Checklist, Metrics, Segmented, Table } from "./data.js";
import { DATAVIZ_CSS } from "./dataviz-styles.js";
import { Section } from "./layout.js";
import { Gallery, Image } from "./media.js";
import { BackToTop, TableOfContents, TEXT_KIT_CSS } from "./text.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
const roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollTo ??= () => {};
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function render(element: ReactElement) {
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return root;
}

const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;

function styleRules(css: string): CSSStyleRule[] {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const rules: CSSStyleRule[] = [];
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if (rule.type === CSSRule.STYLE_RULE) rules.push(rule as CSSStyleRule);
      else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  visit(style.sheet!.cssRules);
  style.remove();
  return rules;
}

describe("BEUI-backed page controls", () => {
  it("leaves chart line drawing to BEUI motion", async () => {
    expect(DATAVIZ_CSS).not.toMatch(/@keyframes|animation\s*:|transition\s*:/);
    await render(
      <>
        <Metrics metrics={[{ value: 12, label: "Active", trend: [1, 3, 2] }]} />
        <LineChart points={[{ value: 1 }, { value: 3 }, { value: 2 }]} legend={false} />
      </>,
    );
    const line = host.querySelector<SVGPathElement>(".rk-chart path.rk-line");
    const clip = host.querySelector<SVGRectElement>(".rk-chart clipPath rect");
    expect(line).not.toBeNull();
    expect(line?.style.strokeDashoffset).toBe("");
    expect(clip?.style.transform).toContain("scaleX(0)");
    const spark = host.querySelector<SVGPathElement>(".rk-spark path.rk-draw");
    expect(spark?.style.strokeDasharray).toBe("1");
    expect(spark?.style.strokeDashoffset).toBe("1");
  });

  it("leaves competing motion on shared controls and disclosures to BEUI", () => {
    const rules = [...styleRules(CONTROLS_CSS), ...styleRules(TEXT_KIT_CSS)];
    const ownsMotion = (rule: CSSStyleRule) =>
      ["transition", "transform", "animation"].some((property) =>
        Boolean(rule.style.getPropertyValue(property)),
      );
    const selectors = rules.flatMap((rule) => rule.selectorText.split(",").map((it) => it.trim()));
    const staticControls = [
      ".rk-button",
      ".rk-link-button",
      ".rk-select-control",
      '.rk-toggle [data-slot="switch"]',
      '.rk-toggle [data-slot="switch"][data-checked] [data-slot="switch-thumb"]',
      ".rk-backtotop button",
      ".rk-section-fold",
    ];
    expect(
      rules
        .filter((rule) =>
          rule.selectorText.split(",").some((it) => staticControls.includes(it.trim())),
        )
        .filter(ownsMotion)
        .map((rule) => rule.selectorText),
    ).toEqual([]);
    expect(
      rules
        .filter((rule) => rule.selectorText.includes(".rk-checkbox"))
        .filter(ownsMotion)
        .map((rule) => rule.selectorText),
    ).toEqual([]);
    expect(selectors).not.toContain('.rk-section-toggle[aria-expanded="false"] svg');
    expect(selectors).not.toContain(".rk-toc-compact svg");
    expect(selectors).not.toContain('.rk-toc-compact[aria-expanded="true"] svg');
  });

  it("keeps labels and input behavior while rendering the shared control primitives", async () => {
    const changes: string[] = [];
    const toggles: boolean[] = [];
    await render(
      <>
        <Button label="Save" onClick={() => changes.push("save")} />
        <Input
          label="Seats"
          type="number"
          min={0}
          value={4}
          onChange={(value) => changes.push(value)}
        />
        <Select
          label="Region"
          value=""
          placeholder="Choose a region"
          options={[
            { value: "eu", label: "Europe" },
            { value: "ap", label: "Asia Pacific" },
          ]}
          onChange={(value) => changes.push(value)}
        />
        <Toggle label="Active only" value={false} onChange={(value) => toggles.push(value)} />
        <Checkbox label="Paid" value />
      </>,
    );

    const button = q<HTMLButtonElement>('button[data-slot="button"]');
    const input = q<HTMLInputElement>('input[data-slot="input"]');
    const select = q<HTMLElement>('[role="combobox"][data-slot="select-trigger"]');
    const toggle = q<HTMLElement>('[role="switch"][data-slot="switch"]');
    const checkbox = q<HTMLElement>('[role="checkbox"][data-slot="checkbox"]');
    expect(q<HTMLLabelElement>("label").htmlFor).toBe(input.id);
    expect(select.id).not.toBe("");
    expect(input.inputMode).toBe("decimal");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(checkbox.getAttribute("aria-readonly")).toBe("true");
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");
    expect(q<HTMLInputElement>(".rk-checkbox input")?.disabled).toBe(true);

    await act(async () => button.click());
    await act(async () => toggle.click());
    await act(async () => select.click());
    const asia = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "Asia Pacific",
    )!;
    await act(async () => asia.click());
    expect(changes).toEqual(["save", "ap"]);
    expect(toggles).toEqual([true]);
  });

  it("uses shared controls for table filtering, sorting, paging, segments and checklists", async () => {
    await render(
      <>
        <Table
          sortable
          columns={["Name"]}
          rows={Array.from({ length: 201 }, (_, index) => [`Row ${index + 1}`])}
        />
        <Segmented options={["Open", "Closed"]} value="Open" />
        <Checklist items={[{ text: "Done", done: true }]} />
      </>,
    );
    expect(q('input[type="search"][data-slot="input"]')).not.toBeNull();
    expect(q('th button[data-slot="button"]')).not.toBeNull();
    expect(q('.rk-table-more button[data-slot="button"]')).not.toBeNull();
    expect(host.querySelectorAll('.rk-segmented button[data-slot="button"]')).toHaveLength(2);
    const check = q('[role="checkbox"][data-slot="checkbox"]');
    expect(check.getAttribute("aria-checked")).toBe("true");
    expect(check.getAttribute("aria-readonly")).toBe("true");
    expect(check.getAttribute("aria-disabled")).toBe("true");
    expect(q<HTMLInputElement>(".rk-check input")?.disabled).toBe(true);
  });

  it("keeps section state through the shared animated disclosure", async () => {
    function Counter() {
      const [count, setCount] = useState(0);
      return (
        <button type="button" onClick={() => setCount((value) => value + 1)}>
          Count {count}
        </button>
      );
    }
    await render(
      <Section heading="Details" collapsible defaultOpen>
        <Counter />
      </Section>,
    );
    expect(q('[data-slot="collapsible"]')).not.toBeNull();
    expect(q("h2.rk-heading")).not.toBeNull();
    expect(q('.rk-section-toggle[data-slot="collapsible-trigger"]')).not.toBeNull();
    expect(q('.rk-section-toggle [data-beui="indicator"]')).not.toBeNull();
    await act(async () => q(".rk-section-toggle").click());
    expect(q(".rk-section-toggle").getAttribute("aria-expanded")).toBe("false");
    await act(async () => q(".rk-section-toggle").click());
    expect(q(".rk-section-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(q(".rk-section-body").textContent).toBe("Count 0");
  });

  it("uses shared buttons for navigation and media without changing their accessible names", async () => {
    const src = "data:image/png;base64,iVBORw0KGgo=";
    await render(
      <>
        <BackToTop label="Top" />
        <TableOfContents
          title="Contents"
          items={Array.from({ length: 16 }, (_, index) => ({
            id: `section-${index}`,
            label: `Section ${index + 1}`,
          }))}
        />
        <Image src={src} alt="Harbour" />
        <Gallery photos={[{ src }, { src }]} />
      </>,
    );
    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length).toBeGreaterThan(3);
    for (const button of buttons) {
      expect(button.dataset.beui, button.getAttribute("aria-label") ?? button.textContent).toBe(
        "button",
      );
    }
    expect(buttons.some((button) => button.getAttribute("aria-label") === "Enlarge Harbour")).toBe(
      true,
    );
    expect(buttons.some((button) => button.getAttribute("aria-label") === "Show photo 2")).toBe(
      true,
    );
    expect(q('.rk-toc-compact [data-beui="indicator"]')).not.toBeNull();
  });

  it("reveals a loaded picture through the shared BEUI fade", async () => {
    const src = "data:image/png;base64,iVBORw0KGgo=";
    const next = "data:image/png;base64,iVBORw0KGgoAAA==";
    const root = await render(<Image src={src} alt="Harbour" />);
    const fade = q('[data-beui="fade"]');
    expect(fade).not.toBeNull();
    expect(fade.style.opacity).toBe("0");
    await act(async () => {
      q<HTMLImageElement>(".rk-picture img").dispatchEvent(new Event("load"));
    });
    await vi.waitFor(() => expect(fade.style.opacity).toBe("1"));

    await act(async () => root.render(<Image src={next} alt="Harbour" />));
    expect(q<HTMLImageElement>(".rk-picture img").getAttribute("src")).toBe(next);
    expect(q(".rk-picture").hasAttribute("data-loading")).toBe(true);
    await vi.waitFor(() => expect(fade.style.opacity).toBe("0"));
    await act(async () => {
      q<HTMLImageElement>(".rk-picture img").dispatchEvent(new Event("load"));
    });
    await vi.waitFor(() => expect(fade.style.opacity).toBe("1"));
  });

  it("moves the image viewer into the shared dialog while preserving dismissal and focus", async () => {
    const src = "data:image/png;base64,iVBORw0KGgo=";
    await render(<Image src={src} alt="Harbour" />);
    const opener = q<HTMLButtonElement>('button[aria-label="Enlarge Harbour"]');
    opener.focus();
    await act(async () => opener.click());
    expect(document.querySelector('[role="dialog"][data-slot="dialog-content"]')).not.toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
