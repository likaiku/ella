import { describe, expect, it } from "vitest";
import { canonicalBusinessProfile } from "../business/business-profile.js";
import { stableJsonValue } from "./approval-effect-key.js";
import { businessProfileDigest } from "./business-profile.js";

/**
 * Hand-written canonical JSON, with object keys in sorted order.
 * The hash was computed with node:crypto over this exact string, not by calling
 * businessProfileDigest.
 */
const FIXTURE_CANONICAL =
  '{"businessDomain":"customer_support","constraints":["No refunds"],"escalationRules":[{"condition":"Customer asks for a refund","target":"HUMAN"}],"objectives":["Answer questions"],"responsePolicy":{"requireSources":true},"responsibilities":["Read policy"],"role":"Support agent","schemaVersion":1}';
const FIXTURE_DIGEST = "sha256:08868efea9229d66eda9b36de331e54a9360cf0d2c1a04277a2c2191b1e75c4b";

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

describe("businessProfileDigest", () => {
  it("matches the hand-computed fixture", () => {
    expect(stableJsonValue(canonicalBusinessProfile(profile))).toBe(FIXTURE_CANONICAL);
    expect(businessProfileDigest(profile)).toBe(FIXTURE_DIGEST);
  });

  it("changes when the role changes", () => {
    expect(businessProfileDigest({ ...profile, role: "Other agent" })).not.toBe(FIXTURE_DIGEST);
  });
});
