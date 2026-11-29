import { OrganizationIntegrationStatusSchema } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { canTransitionOrganizationIntegration } from "./organization-integration-state.js";

describe("organization integration state", () => {
  it("accepts only the persisted resource states", () => {
    expect(OrganizationIntegrationStatusSchema.options).toEqual([
      "pending",
      "connected",
      "disabled",
      "error",
    ]);
  });

  it.each([
    ["pending", "connected"],
    ["pending", "disabled"],
    ["pending", "error"],
    ["connected", "disabled"],
    ["connected", "error"],
    ["disabled", "pending"],
    ["error", "pending"],
    ["error", "disabled"],
  ] as const)("allows %s -> %s", (from, to) => {
    expect(canTransitionOrganizationIntegration(from, to)).toBe(true);
  });

  it.each([
    ["pending", "pending"],
    ["connected", "connected"],
    ["connected", "pending"],
    ["disabled", "connected"],
    ["disabled", "error"],
    ["error", "connected"],
    ["error", "error"],
  ] as const)("rejects %s -> %s", (from, to) => {
    expect(canTransitionOrganizationIntegration(from, to)).toBe(false);
  });
});
