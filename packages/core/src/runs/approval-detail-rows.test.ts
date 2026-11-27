import { expect, it } from "vitest";
import { approvalDetailLabel, approvalDetailRows } from "./approval-detail-rows.js";

it("keeps order, duplicate fields, and colons inside values", () => {
  expect(approvalDetailRows("repo: sample/repo\npath: notes: draft\npath: notes: final")).toEqual([
    { key: "repo", value: "sample/repo" },
    { key: "path", value: "notes: draft" },
    { key: "path", value: "notes: final" },
  ]);
  expect(approvalDetailLabel("repo", "zh-CN")).toBe("仓库");
  expect(approvalDetailLabel("custom", "zh-CN")).toBe("custom");
});

it("falls back to the entire original detail when there is prose or a multiline value", () => {
  expect(approvalDetailRows("Requires manual review.\nrepo: sample/repo")).toBeNull();
  expect(approvalDetailRows("body: First paragraph\nSecond paragraph")).toBeNull();
});
