import { describe, expect, it } from "vitest";
import {
  readStoredWorkflowApprovalRisk,
  readWorkflowApproverGroupId,
  WORKFLOW_APPROVAL_COMMENT_MAX,
  WORKFLOW_APPROVAL_RISK_WHEN_UNSET,
  workflowApprovalComment,
  workflowApprovalNodeRisk,
} from "./workflow-approval.js";

describe("workflowApprovalNodeRisk", () => {
  it("keeps an omitted level on the fail-closed business risk", () => {
    expect(workflowApprovalNodeRisk({})).toBe(WORKFLOW_APPROVAL_RISK_WHEN_UNSET);
  });

  it("accepts a business risk and rejects a free-text level", () => {
    expect(workflowApprovalNodeRisk({ riskLevel: "FINANCIAL" })).toBe("FINANCIAL");
    expect(workflowApprovalNodeRisk({ riskLevel: "low" })).toBeNull();
    expect(workflowApprovalNodeRisk({ riskLevel: "unspecified" })).toBeNull();
  });
});

describe("readWorkflowApproverGroupId", () => {
  it("treats an omitted group as unbound and keeps a role id", () => {
    expect(readWorkflowApproverGroupId({})).toBeNull();
    expect(readWorkflowApproverGroupId({ approverGroupId: null })).toBeNull();
    expect(readWorkflowApproverGroupId({ approverGroupId: "role-finance" })).toBe("role-finance");
  });

  it("rejects an empty or non-string group so it is not stored as unbound", () => {
    expect(readWorkflowApproverGroupId({ approverGroupId: "" })).toBeUndefined();
    expect(readWorkflowApproverGroupId({ approverGroupId: 1 })).toBeUndefined();
  });
});

describe("readStoredWorkflowApprovalRisk", () => {
  it("returns a business risk unchanged and does not relabel a legacy value", () => {
    expect(readStoredWorkflowApprovalRisk("READ_ONLY")).toBe("READ_ONLY");
    expect(readStoredWorkflowApprovalRisk("unspecified")).toBe("unspecified");
    expect(readStoredWorkflowApprovalRisk("low")).toBe("low");
  });
});

describe("workflowApprovalComment", () => {
  it("treats an omitted comment as absent and trims a real one", () => {
    expect(workflowApprovalComment(undefined)).toEqual({ ok: true });
    expect(workflowApprovalComment("  ship it  ")).toEqual({ ok: true, comment: "ship it" });
  });

  it("rejects an empty comment and one past the limit", () => {
    expect(workflowApprovalComment("   ").ok).toBe(false);
    expect(workflowApprovalComment("x".repeat(WORKFLOW_APPROVAL_COMMENT_MAX + 1)).ok).toBe(false);
  });
});
