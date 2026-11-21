import { deliveryPageSource } from "@ella/core";
import { checkPageSource } from "@ella/page-kit/validate";
import { describe, expect, it } from "vitest";

describe("delivery page", () => {
  it("compiles the handoff report", () => {
    const source = deliveryPageSource({
      repositoryId: 55,
      pullNumber: 42,
      headSha: null,
      findings: [{ title: "Fix the check", detail: "Empty input was skipped.", status: "done" }],
    });
    const checked = checkPageSource(source);
    expect(checked.ok).toBe(true);
    const withReason = checkPageSource(
      deliveryPageSource({
        repositoryId: 55,
        pullNumber: 42,
        headSha: null,
        findings: [
          {
            title: 'Rename "helper"',
            detail: "The spec allows this name.\nIt stays.",
            status: "unaddressed",
          },
          { title: "Skip the label", detail: "Closed", status: "closed" },
        ],
      }),
    );
    expect(withReason.ok).toBe(true);
  });
});
