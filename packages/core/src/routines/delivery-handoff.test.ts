import { describe, expect, it } from "vitest";
import {
  deliveryHandoffInstructions,
  deliveryPageSource,
  pullRequestHandoffTarget,
  shellPassesDeliveryCheck,
} from "./delivery-handoff.js";

const opened = {
  event: "pull_request",
  action: "opened",
  repositoryId: 55,
  number: 42,
  headSha: "a".repeat(40),
};

describe("pull request handoff target", () => {
  it("keeps an opened pull request and drops other events", () => {
    expect(pullRequestHandoffTarget(opened.event, opened)).toEqual({
      repositoryId: 55,
      pullNumber: 42,
      headSha: "a".repeat(40),
    });
    expect(pullRequestHandoffTarget("push", opened)).toBeNull();
    expect(pullRequestHandoffTarget("pull_request", { ...opened, action: "labeled" })).toBeNull();
    expect(pullRequestHandoffTarget("pull_request", { ...opened, merged: true })).toBeNull();
    expect(pullRequestHandoffTarget("pull_request", { action: "opened" })).toBeNull();
  });
});

describe("delivery handoff instructions", () => {
  it("names the handoff and keeps merge and deploy on approval", () => {
    const text = deliveryHandoffInstructions([
      { id: "handoff-1", repositoryId: 55, pullNumber: 42 },
    ]);
    expect(text).toContain("handoff handoff-1");
    expect(text).toContain("delivery_finding");
    expect(text).toContain("delivery_close");
    expect(text).toContain("Do not merge, deploy, or change the server.");
    expect(text).toContain("delivery_unaddressed");
    expect(text).toContain("Code review");
    expect(deliveryHandoffInstructions([])).toBe("");
  });

  it("names a check only when the handoff has one", () => {
    const text = deliveryHandoffInstructions([
      { id: "handoff-1", repositoryId: 55, pullNumber: 42, checkCommand: "pnpm test" },
    ]);
    expect(text).toContain("check: pnpm test");
    expect(text).toContain("exits 0");
  });
});

describe("delivery check", () => {
  it("accepts only the stored command when it exits 0", () => {
    expect(shellPassesDeliveryCheck("pnpm test", "pnpm test", 0)).toBe(true);
    expect(shellPassesDeliveryCheck(" pnpm test ", "pnpm test", 0)).toBe(true);
    expect(shellPassesDeliveryCheck("pnpm test", "pnpm test", 1)).toBe(false);
    expect(shellPassesDeliveryCheck("pnpm test", "pnpm test --watch", 0)).toBe(false);
    expect(shellPassesDeliveryCheck("  ", "pnpm test", 0)).toBe(false);
    expect(shellPassesDeliveryCheck(null, "pnpm test", 0)).toBe(false);
  });
});

describe("delivery page source", () => {
  it("records scope, done changes, acceptance, and closed leftovers", () => {
    const source = deliveryPageSource({
      repositoryId: 55,
      pullNumber: 42,
      headSha: "abc",
      findings: [
        { title: "Fix the check", detail: "The check skipped empty input.", status: "done" },
        { title: "Rename the label", detail: "Left as is.", status: "closed" },
      ],
    });
    expect(source).toContain("Read each done ticket");
    expect(source).toContain("does not merge or deploy");
    expect(source).toContain("Fix the check");
    expect(source).toContain("Rename the label");
    expect(source).toContain('"Repository"');
    expect(source).toContain("Not fixed");
    expect(source).not.toContain("Still open");
    const withReason = deliveryPageSource({
      repositoryId: 55,
      pullNumber: 42,
      headSha: null,
      findings: [
        {
          title: "Rename the helper",
          detail: "The spec allows this name.",
          status: "unaddressed",
        },
      ],
    });
    expect(withReason).toContain("Unaddressed");
    expect(withReason).toContain("Rename the helper: The spec allows this name.");
  });
});
