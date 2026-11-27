import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ToolSteps } from "./ToolActivityDisclosure";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
}));

const steps = [
  { label: "Listed folders", count: 1 },
  { label: "Reading notes", count: 2 },
];

it("uses the shared BEUI pulse only for the current tool step", () => {
  const html = renderToStaticMarkup(<ToolSteps steps={steps} currentIndex={1} />);
  const running = html.match(/<span[^>]*>◷<\/span>/)?.[0];
  const completed = html.match(/<span[^>]*>✓<\/span>/)?.[0];

  expect(running).toContain("text-warning");
  expect(running).toContain('data-beui="pulse"');
  expect(running).toContain('data-tool-state="running"');
  expect(completed).toContain("text-success");
  expect(completed).not.toContain("pulse");
  expect(html).not.toContain("rkPulse");
  expect(html).toContain("Reading notes ×2");
});

it("leaves all steps static when nothing is current", () => {
  const html = renderToStaticMarkup(<ToolSteps steps={steps} />);
  expect(html.match(/text-success/g)).toHaveLength(2);
  expect(html).not.toContain("rkPulse");
  expect(html).not.toContain('data-beui="pulse"');
  expect(html).not.toContain("text-warning");
});
