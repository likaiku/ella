import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SuccessPop } from "./primitives";

describe("SuccessPop", () => {
  it("announces its label politely from the root status region", () => {
    const html = renderToString(<SuccessPop label="Saved" />);
    const rootTag = html.slice(0, html.indexOf(">") + 1);

    expect(rootTag).toContain('role="status"');
    expect(html).toContain("Saved");
  });

  it("uses BEUI check and upward-reveal primitives instead of bespoke keyframes", () => {
    const html = renderToString(<SuccessPop label="Saved" />);

    expect(html).toContain('data-beui="success-mark"');
    expect(html).toContain('data-success-mark=""');
    expect(html).toContain('data-beui="fade-up"');
    expect(html).not.toContain("bui-pop-in");
    expect(html).not.toContain("bui-fade-up");
    expect(html).not.toContain("animate-[");
  });

  it("keeps its label readable without requiring custom Beautiful UI CSS", () => {
    const html = renderToString(<SuccessPop label="Done" />);

    expect(html).not.toContain("beautiful-ui");
    expect(html).toContain("Done");
  });
});
