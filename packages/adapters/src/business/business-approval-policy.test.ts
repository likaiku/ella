import { DEFAULT_BUSINESS_APPROVAL_MODES } from "@ella/contracts";
import { JsonColumnMismatchError } from "@ella/db";
import { describe, expect, it } from "vitest";
import {
  effectApprovalRequirements,
  loadBusinessApprovalModes,
} from "./business-approval-policy.js";

function dbWith(approvalModes: unknown, id = "policy-1") {
  return {
    businessApprovalPolicy: {
      findUnique: async () => (approvalModes === undefined ? null : { id, approvalModes }),
    },
  } as never;
}

describe("loadBusinessApprovalModes", () => {
  it("returns the default modes when the space saved none", async () => {
    await expect(loadBusinessApprovalModes(dbWith(undefined), "space-1")).resolves.toEqual(
      DEFAULT_BUSINESS_APPROVAL_MODES,
    );
  });

  it("rejects a stored policy that does not match the schema", async () => {
    await expect(
      loadBusinessApprovalModes(dbWith({ FINANCIAL: "DUAL" }), "space-1"),
    ).rejects.toBeInstanceOf(JsonColumnMismatchError);
  });

  it("reads the stored modes", async () => {
    const modes = {
      ...DEFAULT_BUSINESS_APPROVAL_MODES,
      FINANCIAL: "DUAL" as const,
    };
    await expect(loadBusinessApprovalModes(dbWith(modes), "space-1")).resolves.toEqual(modes);
  });
});

describe("effectApprovalRequirements", () => {
  it("takes the risk only from the manifest and raises the count for DUAL", () => {
    const modes = { ...DEFAULT_BUSINESS_APPROVAL_MODES, FINANCIAL: "DUAL" as const };
    expect(
      effectApprovalRequirements(modes, {
        effect: "payment",
        risk: "L0",
        profile: { risk: "READ_ONLY" },
      } as never),
    ).toEqual({ requiredApprovals: 2, risk: "FINANCIAL" });
  });

  it("never drops below one approval when the tool policy asks", () => {
    expect(
      effectApprovalRequirements(DEFAULT_BUSINESS_APPROVAL_MODES, {
        effect: "read",
        risk: "L0",
      }),
    ).toEqual({ requiredApprovals: 1, risk: "READ_ONLY" });
  });
});
