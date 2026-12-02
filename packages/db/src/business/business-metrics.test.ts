import { BusinessMetricSchema } from "@ella/contracts";
import { describe, expect, it } from "vitest";

describe("business metric availability", () => {
  it("distinguishes a measured zero from an empty sample", () => {
    const zero = { source: "run", availability: "available", value: 0 };
    const empty = { source: "run", availability: "unavailable", reason: "no_observations" };
    expect(BusinessMetricSchema.parse(zero)).toEqual(zero);
    expect(BusinessMetricSchema.parse(empty)).toEqual(empty);
    expect(BusinessMetricSchema.safeParse({ ...empty, value: 0 }).success).toBe(false);
    expect(BusinessMetricSchema.safeParse({ ...zero, value: undefined }).success).toBe(false);
  });

  it("rejects extra payloads or free-form reasons", () => {
    const empty = { source: "run", availability: "unavailable", reason: "no_observations" };
    expect(BusinessMetricSchema.safeParse({ ...empty, request: {} }).success).toBe(false);
    expect(BusinessMetricSchema.safeParse({ ...empty, reason: "user content" }).success).toBe(
      false,
    );
  });
});
