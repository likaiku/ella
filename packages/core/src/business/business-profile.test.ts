import { describe, expect, it } from "vitest";
import { parseBusinessProfile } from "./business-profile.js";

const profile = {
  schemaVersion: 1 as const,
  businessDomain: "customer_support",
  role: "Support agent",
  objectives: ["Answer questions"],
  responsibilities: ["Read policy"],
  constraints: ["No refunds"],
  escalationRules: [{ condition: "Customer asks for a refund", target: "HUMAN" as const }],
  responsePolicy: { requireSources: true },
};

describe("parseBusinessProfile", () => {
  it("parses a profile and keeps escalation condition as text", () => {
    const parsed = parseBusinessProfile({
      ...profile,
      escalationRules: [{ condition: "status == refund || eval('no')", target: "HUMAN" }],
    });
    expect(parsed.escalationRules[0]?.condition).toBe("status == refund || eval('no')");
  });

  it("rejects an unknown field", () => {
    expect(() => parseBusinessProfile({ ...profile, notes: "nope" })).toThrow(/notes/i);
  });

  it("rejects a secret-shaped key", () => {
    expect(() => parseBusinessProfile({ ...profile, apiKey: "secret" })).toThrow(/apiKey/i);
    expect(() => parseBusinessProfile({ ...profile, password: "secret" })).toThrow(/password/i);
    expect(() => parseBusinessProfile({ ...profile, token: "secret" })).toThrow(/token/i);
  });

  it("rejects an objective past the length limit", () => {
    expect(() => parseBusinessProfile({ ...profile, objectives: ["x".repeat(281)] })).toThrow();
  });

  it("rejects too many objectives", () => {
    expect(() =>
      parseBusinessProfile({ ...profile, objectives: Array.from({ length: 21 }, () => "One") }),
    ).toThrow();
  });

  it("allows the word password inside descriptive text", () => {
    const parsed = parseBusinessProfile({
      ...profile,
      constraints: ["Never ask the customer for a password."],
    });
    expect(parsed.constraints[0]).toContain("password");
  });
});
