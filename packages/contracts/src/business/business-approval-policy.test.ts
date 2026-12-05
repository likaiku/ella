import { describe, expect, it } from "vitest";
import {
  BusinessApprovalModesSchema,
  BusinessApprovalPolicyV1Schema,
  DEFAULT_BUSINESS_APPROVAL_MODES,
  requiredApprovalsForRisk,
  requiredApprovalsWhenAsked,
} from "./business-approval-policy.js";

describe("BusinessApprovalPolicyV1Schema", () => {
  it("accepts exactly the five risk levels", () => {
    expect(
      BusinessApprovalModesSchema.parse({
        READ_ONLY: "AUTO",
        LOW_RISK_WRITE: "AUTO",
        HIGH_RISK_WRITE: "DUAL",
        FINANCIAL: "SINGLE",
        EXTERNAL_COMMUNICATION: "SINGLE",
      }),
    ).toBeDefined();
  });

  it("rejects a missing level, an unknown level, and an unknown mode", () => {
    expect(
      BusinessApprovalModesSchema.safeParse({
        READ_ONLY: "AUTO",
        LOW_RISK_WRITE: "AUTO",
        HIGH_RISK_WRITE: "DUAL",
        FINANCIAL: "SINGLE",
      }).success,
    ).toBe(false);
    expect(
      BusinessApprovalModesSchema.safeParse({
        ...DEFAULT_BUSINESS_APPROVAL_MODES,
        SOMETHING_ELSE: "AUTO",
      }).success,
    ).toBe(false);
    expect(
      BusinessApprovalModesSchema.safeParse({
        ...DEFAULT_BUSINESS_APPROVAL_MODES,
        FINANCIAL: "TRIPLE",
      }).success,
    ).toBe(false);
  });

  it("accepts only schema version 1", () => {
    expect(
      BusinessApprovalPolicyV1Schema.safeParse({
        schemaVersion: 2,
        approvalModes: DEFAULT_BUSINESS_APPROVAL_MODES,
      }).success,
    ).toBe(false);
  });
});

describe("required approvals", () => {
  it("maps AUTO to zero, SINGLE to one and DUAL to two", () => {
    const modes = {
      READ_ONLY: "AUTO" as const,
      LOW_RISK_WRITE: "SINGLE" as const,
      HIGH_RISK_WRITE: "DUAL" as const,
      FINANCIAL: "DUAL" as const,
      EXTERNAL_COMMUNICATION: "AUTO" as const,
    };
    expect(requiredApprovalsForRisk(modes, "READ_ONLY")).toBe(0);
    expect(requiredApprovalsForRisk(modes, "LOW_RISK_WRITE")).toBe(1);
    expect(requiredApprovalsForRisk(modes, "HIGH_RISK_WRITE")).toBe(2);
    expect(requiredApprovalsForRisk(modes, "FINANCIAL")).toBe(2);
    expect(requiredApprovalsForRisk(modes, "EXTERNAL_COMMUNICATION")).toBe(0);
  });

  it("keeps one person when the tool policy asks even under AUTO", () => {
    expect(requiredApprovalsWhenAsked(DEFAULT_BUSINESS_APPROVAL_MODES, "READ_ONLY")).toBe(1);
  });
});
