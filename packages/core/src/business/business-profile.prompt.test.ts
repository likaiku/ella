import { describe, expect, it } from "vitest";
import { parseBusinessProfile } from "./business-profile.js";
import { renderBusinessProfilePrompt } from "./business-profile.prompt.js";

const profile = parseBusinessProfile({
  schemaVersion: 1,
  businessDomain: "customer_support",
  role: "Support agent",
  objectives: ["Answer questions"],
  responsibilities: ["Read policy"],
  constraints: ["No refunds"],
  escalationRules: [{ condition: "Customer asks for a refund", target: "HUMAN" }],
  responsePolicy: { requireSources: true },
});

describe("renderBusinessProfilePrompt", () => {
  it("is byte-stable for the same profile and different for another", () => {
    const first = renderBusinessProfilePrompt(profile);
    const second = renderBusinessProfilePrompt(profile);
    expect(first).toBe(second);
    const other = renderBusinessProfilePrompt(
      parseBusinessProfile({ ...profile, role: "Other agent" }),
    );
    expect(other).not.toBe(first);
  });

  it("prints the escalation condition as text", () => {
    expect(renderBusinessProfilePrompt(profile)).toContain("Customer asks for a refund");
    expect(renderBusinessProfilePrompt(profile)).not.toContain("apiKey");
    expect(renderBusinessProfilePrompt(profile)).not.toMatch(
      /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^/\s]+@/i,
    );
  });
});
